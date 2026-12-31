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

const TARGET_SAMPLE_RATE = 16_000

function downsampleLinear(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === TARGET_SAMPLE_RATE || input.length === 0) {
    return input
  }
  const ratio = sourceRate / TARGET_SAMPLE_RATE
  const outLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const a = input[Math.min(idx, input.length - 1)]
    const b = input[Math.min(idx + 1, input.length - 1)]
    out[i] = a + (b - a) * frac
  }
  return out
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
  stop: () => void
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
  let sourceNode: MediaStreamAudioSourceNode | undefined
  let stopped = false

  const stop = () => {
    if (stopped) return
    stopped = true
    workletNode?.port.close()
    workletNode?.disconnect()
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
    context = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })
    if (context.state === 'suspended') {
      await context.resume()
    }
    const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' })
    workletUrl = URL.createObjectURL(blob)
    await context.audioWorklet.addModule(workletUrl)
    sourceNode = context.createMediaStreamSource(stream)
    workletNode = new AudioWorkletNode(context, 'jaz-pcm-processor')
    const sampleRate = context.sampleRate
    workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (stopped || !(event.data instanceof Float32Array) || event.data.length === 0) return
      const pcm = downsampleLinear(event.data, sampleRate)
      onSamples(pcm)
      onLevel(rmsLevel(pcm))
    }
    sourceNode.connect(workletNode)
    return { stop }
  } catch (error) {
    stop()
    throw error
  }
}
