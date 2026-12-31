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

/**
 * Stateful linear resampler + chunker. Keeps the fractional phase cursor and
 * partial output chunk across AudioWorklet 128-sample quantums so 48 kHz and
 * 44.1 kHz microphones convert continuously without boundary clicks or drift.
 */
export class PcmResampler {
  private readonly ratio: number
  private readonly chunkSize: number
  private readonly pendingOut: number[] = []
  private sourcePos = 0
  private lastSample = 0
  private hasLast = false

  constructor(sourceRate: number, targetRate = DICTATION_SAMPLE_RATE, chunkSize = DICTATION_CHUNK_SAMPLES) {
    if (!Number.isFinite(sourceRate) || sourceRate <= 0) {
      throw new Error(`Invalid sample rate: ${sourceRate}`)
    }
    this.ratio = sourceRate / targetRate
    this.chunkSize = Math.max(1, chunkSize)
  }

  push(input: Float32Array): Float32Array[] {
    if (input.length === 0) {
      return []
    }
    if (this.ratio === 1) {
      for (let i = 0; i < input.length; i++) {
        this.pendingOut.push(input[i])
      }
    } else {
      // Virtual index -1 holds the previous block's final sample for seamless interpolation.
      while (this.sourcePos < input.length) {
        const idx = Math.floor(this.sourcePos)
        const frac = this.sourcePos - idx
        const a = idx < 0 ? (this.hasLast ? this.lastSample : input[0]) : input[idx]
        const nextIdx = idx + 1
        if (nextIdx >= input.length) {
          break
        }
        const b = nextIdx < 0 ? this.lastSample : input[nextIdx]
        this.pendingOut.push(a + (b - a) * frac)
        this.sourcePos += this.ratio
      }
      this.sourcePos -= input.length
      this.lastSample = input[input.length - 1]
      this.hasLast = true
    }

    const chunks: Float32Array[] = []
    while (this.pendingOut.length >= this.chunkSize) {
      chunks.push(Float32Array.from(this.pendingOut.splice(0, this.chunkSize)))
    }
    return chunks
  }

  flush(): Float32Array | null {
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
      echoCancellation: true,
      noiseSuppression: true,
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
