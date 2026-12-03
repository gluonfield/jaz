import type { VoiceHost } from '@/lib/voice/host'
import { voiceProvider } from '@/lib/voice/provider'
import type { VoiceEvent } from '@/lib/voice/protocol'
import { OpenAIVoiceSignaling } from '@/lib/voice/openaiSignaling'
import { ClaudeVoiceSignaling } from '@/lib/voice/claudeSignaling'
import type { VoiceTrace } from '@/lib/voice/diagnostics'
import type { VoiceSignaling } from '@/lib/voice/signaling'

export class VoiceConnection {
  private peer = new RTCPeerConnection()
  private signaling?: VoiceSignaling
  private abort = new AbortController()
  private microphone?: MediaStream
  private audio = new Audio()
  private context = new AudioContext()
  private ending = false
  private closed = false
  private timer?: ReturnType<typeof setTimeout>
  private duckRamp?: ReturnType<typeof setInterval>
  private duckRestore?: ReturnType<typeof setTimeout>
  private ducked = false
  readonly analyser = this.context.createAnalyser()
  readonly outputAnalyser = this.context.createAnalyser()

  constructor(private onEvent: (event: VoiceEvent) => void, private trace: VoiceTrace, private host: VoiceHost) {
    this.audio.autoplay = true
    for (const type of ['playing', 'waiting', 'pause', 'ended']) {
      this.audio.addEventListener(type, () => this.trace(`playback_${type}`, { detail: this.audio.muted ? 'muted media element' : 'media element' }))
    }
    this.analyser.fftSize = 256
    this.outputAnalyser.fftSize = 256
    this.peer.onconnectionstatechange = () => {
      if (this.peer.connectionState === 'failed') this.fail('Voice disconnected. Start voice again to reconnect.')
    }
    this.peer.ontrack = ({ track }) => {
      if (track.kind !== 'audio' || this.closed) return
      const stream = new MediaStream([track])
      this.audio.srcObject = stream
      this.context.createMediaStreamSource(stream).connect(this.outputAnalyser)
      void this.audio.play().catch(() => this.fail('Audio playback was blocked. Start voice again to allow playback.'))
    }
  }

  async start(sessionId: string, loadContext: () => Promise<string>) {
    this.timer = setTimeout(() => this.fail('Connecting voice timed out. Please try again.'), 45_000)
    const [settings, chatContext] = await Promise.all([this.host.getSettings(this.abort.signal), loadContext(), this.prepareMicrophone()])
    if (this.closed || this.ending) {
      return
    }
    const provider = voiceProvider(settings?.provider)
    if (provider === 'claude') {
      const provider = settings.providers.find((provider) => provider.id === 'claude')
      if (!provider?.available) {
        throw new Error(provider?.reason ?? 'Sign in to Claude in the Jaz side browser.')
      }
    }
    const event = (event: VoiceEvent) => {
      if (this.closed) {
        return
      }
      if (event.type === 'ready') {
        clearTimeout(this.timer)
      }
      if (event.type === 'closed' || event.type === 'error') {
        this.dispose()
      }
      this.onEvent(event)
    }
    this.signaling = provider === 'claude'
      ? new ClaudeVoiceSignaling(this.peer, event, this.trace, settings.voice, this.host)
      : new OpenAIVoiceSignaling(this.peer, event, this.trace, this.host, provider)
    if (this.closed || this.ending) {
      return
    }
    await this.peer.setLocalDescription(await this.peer.createOffer())
    await this.gatherICE()
    if (this.closed || this.ending) {
      return
    }
    const sdp = this.peer.localDescription?.sdp
    if (!sdp) {
      throw new Error('Could not prepare the microphone connection.')
    }
    await this.signaling.start(sessionId, sdp, chatContext)
  }

  private async prepareMicrophone() {
    await this.context.resume()
    if (this.closed || this.ending) return
    const microphone = await this.host.requestMicrophone()
    if (this.closed || this.ending) {
      microphone.getTracks().forEach((track) => track.stop())
      return
    }
    this.microphone = microphone
    for (const track of microphone.getAudioTracks()) {
      this.peer.addTrack(track, microphone)
      track.onended = () => this.fail('Microphone disconnected. Start voice again to reconnect.')
    }
    this.context.createMediaStreamSource(microphone).connect(this.analyser)
  }

  append(text: string, speak = false, delegationId?: string, sourceSeq?: number): void {
    this.signaling?.append(text, speak, delegationId, sourceSeq)
  }

  mute(muted: boolean) {
    this.microphone?.getAudioTracks().forEach((track) => { track.enabled = !muted })
  }

  muteSpeaker(muted: boolean) {
    this.audio.muted = muted
  }

  duckPlayback(durationMs = 450) {
    if (this.closed || this.ending || this.audio.muted) return
    this.ducked = true
    clearTimeout(this.duckRestore)
    this.rampAudioVolume(0, 20)
    this.duckRestore = setTimeout(() => this.restorePlayback(), durationMs)
  }

  restorePlayback() {
    clearTimeout(this.duckRestore)
    this.duckRestore = undefined
    if (!this.ducked || this.closed || this.ending) return
    this.ducked = false
    this.rampAudioVolume(1, 20)
  }

  private clearDuckTimers() {
    clearTimeout(this.duckRestore)
    this.duckRestore = undefined
    clearInterval(this.duckRamp)
    this.duckRamp = undefined
    this.ducked = false
  }

  private rampAudioVolume(target: number, durationMs: number) {
    clearInterval(this.duckRamp)
    this.duckRamp = undefined
    const start = typeof this.audio.volume === 'number' && Number.isFinite(this.audio.volume) ? this.audio.volume : 1
    if (Math.abs(start - target) < 0.01) {
      this.audio.volume = target
      return
    }
    const steps = 4
    const intervalMs = Math.max(4, Math.round(durationMs / steps))
    let step = 0
    this.duckRamp = setInterval(() => {
      step += 1
      if (this.closed || this.ending || step >= steps) {
        clearInterval(this.duckRamp)
        this.duckRamp = undefined
        if (!this.closed && !this.ending) {
          this.audio.volume = target
        }
        return
      }
      this.audio.volume = start + (target - start) * (step / steps)
    }, intervalMs)
  }

  end() {
    if (this.closed || this.ending) return
    this.ending = true
    this.mute(true)
    this.audio.muted = true
    clearTimeout(this.timer)
    this.clearDuckTimers()
    if (this.signaling) {
      this.signaling.end()
    } else {
      this.dispose()
      this.onEvent({ type: 'closed' })
    }
  }

  dispose() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.clearDuckTimers()
    this.abort.abort()
    this.microphone?.getTracks().forEach((track) => track.stop())
    this.audio.pause()
    this.audio.srcObject = null
    this.signaling?.dispose()
    this.peer.close()
    void this.context.close()
  }

  private fail(message: string) {
    if (this.closed) return
    this.trace('connection_failed', { detail: message })
    this.dispose()
    this.onEvent({ type: 'error', message })
  }

  private gatherICE(fastWindowMs = 150): Promise<void> {
    if (this.peer.iceGatheringState === 'complete') return Promise.resolve()
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.peer.removeEventListener('icegatheringstatechange', changed)
        this.abort.signal.removeEventListener('abort', aborted)
        clearTimeout(timeout)
      }
      const changed = () => {
        if (this.peer.iceGatheringState !== 'complete') return
        cleanup()
        resolve()
      }
      const aborted = () => {
        cleanup()
        reject(new DOMException('Voice ended', 'AbortError'))
      }
      // OpenAI and Claude answer with public ICE-lite candidates; waiting up to
      // 10s for slow virtual/VPN/mDNS interfaces stalls connect for no gain.
      const timeout = setTimeout(() => {
        cleanup()
        resolve()
      }, fastWindowMs)
      this.peer.addEventListener('icegatheringstatechange', changed)
      this.abort.signal.addEventListener('abort', aborted, { once: true })
      changed()
      if (this.abort.signal.aborted) aborted()
    })
  }
}
