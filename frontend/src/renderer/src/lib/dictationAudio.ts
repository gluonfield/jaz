const WORKLET_CODE = `
class JazPcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0]
    if (channel && channel.length > 0) {
      this.port.postMessage(channel.slice())
    }
    return true
  }
}
registerProcessor('jaz-pcm-processor', JazPcmProcessor)
`

export const DICTATION_SAMPLE_RATE = 16_000
export const DICTATION_CHUNK_SAMPLES = 1_600

const SINC_HALF_TAPS_PER_RATIO = 28
const SINC_CUTOFF_RATIO = 0.45 // 7.2 kHz cutoff at 16 kHz target (below 8 kHz Nyquist).

/**
 * Stateful anti-aliasing Blackman-windowed sinc resampler + chunker.
 * Low-pass filters around 7.2 kHz before decimating 48 / 44.1 kHz mic audio
 * to 16 kHz so >8 kHz fricative/sibilant energy cannot fold back into speech.
 */
export class PcmResampler {
  private readonly ratio: number
  private readonly chunkSize: number
  private readonly halfTaps: number
  private readonly cutoff: number
  private readonly pendingOut: number[] = []
  private readonly history: number[] = []
  private sourcePos = 0

  constructor(sourceRate: number, targetRate = DICTATION_SAMPLE_RATE, chunkSize = DICTATION_CHUNK_SAMPLES) {
    if (!Number.isFinite(sourceRate) || sourceRate <= 0 || !Number.isFinite(targetRate) || targetRate <= 0) {
      throw new Error(`Invalid sample rate: ${sourceRate} -> ${targetRate}`)
    }
    this.ratio = sourceRate / targetRate
    this.chunkSize = Math.max(1, chunkSize)
    if (this.ratio > 1) {
      this.halfTaps = Math.max(8, Math.ceil(SINC_HALF_TAPS_PER_RATIO * this.ratio))
      this.cutoff = (SINC_CUTOFF_RATIO * targetRate) / sourceRate
    } else {
      this.halfTaps = 0
      this.cutoff = 0
    }
  }

  private sampleSinc(center: number): number {
    const start = Math.floor(center) - this.halfTaps
    const end = Math.floor(center) + this.halfTaps
    const len = this.history.length
    const twoHalf = 2 * this.halfTaps
    let acc = 0
    let weightSum = 0
    for (let j = start; j <= end; j++) {
      if (j < 0 || j >= len) {
        continue
      }
      const d = j - center
      const x = 2 * d * this.cutoff
      const sinc = Math.abs(x) < 1e-8 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const u = (d + this.halfTaps) / twoHalf
      if (u < 0 || u > 1) {
        continue
      }
      const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u)
      const weight = sinc * window
      acc += this.history[j] * weight
      weightSum += weight
    }
    return weightSum > 0 ? acc / weightSum : 0
  }

  private takeChunks(): Float32Array[] {
    const chunks: Float32Array[] = []
    while (this.pendingOut.length >= this.chunkSize) {
      chunks.push(Float32Array.from(this.pendingOut.splice(0, this.chunkSize)))
    }
    return chunks
  }

  private drainReady(flushAll: boolean): Float32Array[] {
    if (this.ratio > 1) {
      while (flushAll ? this.sourcePos < this.history.length : Math.floor(this.sourcePos) + this.halfTaps < this.history.length) {
        this.pendingOut.push(this.sampleSinc(this.sourcePos))
        this.sourcePos += this.ratio
      }
      if (!flushAll) {
        const drop = Math.max(0, Math.floor(this.sourcePos) - this.halfTaps)
        if (drop > 0) {
          this.history.splice(0, drop)
          this.sourcePos -= drop
        }
      } else {
        this.history.length = 0
        this.sourcePos = 0
      }
    } else if (this.ratio < 1) {
      const limit = flushAll ? this.history.length : this.history.length - 1
      while (this.sourcePos < limit) {
        const idx = Math.floor(this.sourcePos)
        const frac = this.sourcePos - idx
        const a = this.history[idx]
        const b = this.history[Math.min(idx + 1, this.history.length - 1)]
        this.pendingOut.push(a + (b - a) * frac)
        this.sourcePos += this.ratio
      }
      if (!flushAll) {
        const drop = Math.max(0, Math.floor(this.sourcePos))
        if (drop > 0) {
          this.history.splice(0, drop)
          this.sourcePos -= drop
        }
      } else {
        this.history.length = 0
        this.sourcePos = 0
      }
    }

    return flushAll ? [] : this.takeChunks()
  }

  push(input: Float32Array): Float32Array[] {
    if (input.length === 0) {
      return []
    }
    if (this.ratio === 1) {
      for (let i = 0; i < input.length; i++) {
        this.pendingOut.push(input[i])
      }
      return this.takeChunks()
    }
    for (let i = 0; i < input.length; i++) {
      this.history.push(input[i])
    }
    return this.drainReady(false)
  }

  flush(): Float32Array | null {
    if (this.ratio !== 1 && this.history.length > 0) {
      this.drainReady(true)
    }
    if (this.pendingOut.length === 0) {
      return null
    }
    const tail = Float32Array.from(this.pendingOut)
    this.pendingOut.length = 0
    return tail
  }
}

function rmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i]
  }
  return Math.min(1, Math.sqrt(sum / samples.length))
}

export interface DictationMicHandle {
  stop: (flush?: boolean) => void
}

export async function startDictationMic({
  onSamples,
  onLevel,
}: {
  onSamples: (samples: Float32Array) => void
  onLevel: (level: number) => void
}): Promise<DictationMicHandle> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone capture is unavailable.')
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
    },
  })
  let context: AudioContext | undefined
  let workletUrl: string | undefined
  let workletNode: AudioWorkletNode | undefined
  let sinkNode: GainNode | undefined
  let sourceNode: MediaStreamAudioSourceNode | undefined
  let resampler: PcmResampler | undefined
  let stopped = false

  const stop = (flush = false) => {
    if (stopped) return
    stopped = true
    if (flush && resampler) {
      const tail = resampler.flush()
      if (tail) {
        onSamples(tail)
      }
    }
    workletNode?.port.close()
    workletNode?.disconnect()
    sinkNode?.disconnect()
    sourceNode?.disconnect()
    for (const track of stream.getTracks()) {
      track.stop()
    }
    if (workletUrl) {
      URL.revokeObjectURL(workletUrl)
      workletUrl = undefined
    }
    void context?.close().catch(() => {})
  }

  try {
    try {
      context = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE })
    } catch {
      context = new AudioContext()
    }
    if (context.state === 'suspended') {
      await context.resume()
    }
    resampler = new PcmResampler(context.sampleRate, DICTATION_SAMPLE_RATE, DICTATION_CHUNK_SAMPLES)
    const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' })
    workletUrl = URL.createObjectURL(blob)
    await context.audioWorklet.addModule(workletUrl)
    sourceNode = context.createMediaStreamSource(stream)
    workletNode = new AudioWorkletNode(context, 'jaz-pcm-processor')
    // Keep the AudioWorklet graph attached to destination via a silent sink so
    // Chromium always pulls audio quantums continuously.
    sinkNode = context.createGain()
    sinkNode.gain.value = 0
    workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (stopped || !resampler || !(event.data instanceof Float32Array) || event.data.length === 0) return
      onLevel(rmsLevel(event.data))
      for (const chunk of resampler.push(event.data)) {
        onSamples(chunk)
      }
    }
    sourceNode.connect(workletNode)
    workletNode.connect(sinkNode)
    sinkNode.connect(context.destination)
    return { stop }
  } catch (error) {
    stop(false)
    throw error
  }
}
