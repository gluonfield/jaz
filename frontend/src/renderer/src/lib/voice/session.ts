import type { VoiceHost } from '@/lib/voice/host'
import { VoiceConnection } from '@/lib/voice/connection'
import { VoiceAdmission } from '@/lib/voice/admission'
import { VoiceTaskStream } from '@/lib/voice/taskStream'
import { VoiceRecorder } from '@/lib/voice/recorder'
import { VoiceTranscriptWriter } from '@/lib/voice/writer'
import type { VoiceStatus } from '@shared/voice'
import type { VoiceDiagnostic, VoiceTrace } from '@/lib/voice/diagnostics'

export type VoiceState = VoiceStatus & {
  analyser: AnalyserNode | null
  outputAnalyser: AnalyserNode | null
}

export const initialVoiceState: VoiceState = { phase: 'off', muted: false, speakerMuted: false, activity: null, error: '', transcript: [], analyser: null, outputAnalyser: null }

export class VoiceSession {
  private state = initialVoiceState
  private connection?: VoiceConnection
  private stop = () => {}
  private writer?: VoiceTranscriptWriter
  private diagnostics: VoiceTranscriptWriter<VoiceDiagnostic>
  sendText: (text: string) => boolean = () => false

  get phase() {
    return this.state.phase
  }

  constructor(private sessionId: string, private onState: (state: VoiceState) => void, private refresh: () => void, private host: VoiceHost) {
    this.diagnostics = new VoiceTranscriptWriter((records) => host.saveDiagnostics(sessionId, records), () => {})
    if (!host.transcript) {
      const save = host.saveTranscript
      this.writer = new VoiceTranscriptWriter(
        (messages) => save(sessionId, messages),
        () => {
          this.update({})
          this.refresh()
        },
      )
    }
  }

  private update(change: Partial<VoiceState>) {
    this.state = { ...this.state, ...change }
    this.onState({ ...this.state, error: [this.state.error, this.writer?.error].filter(Boolean).join(' ') })
  }

  start = () => {
    this.stop()
    this.connection?.dispose()
    this.connection = undefined
    const abort = new AbortController()
    const recorder = new VoiceRecorder()
    const started = performance.now()
    const trace: VoiceTrace = (stage, detail) => this.diagnostics.append({ id: crypto.randomUUID(), call_id: recorder.callId, stage, at: new Date().toISOString(), elapsed_ms: performance.now() - started, ...detail })
    const transcripts = new Set<string>()
    let assistantSpeaking = false
    let assistantEndedAt = 0
    let lastAssistantMessageId: string | undefined
    let interruptedAssistantMessageId: string | undefined
    let bargeInActive = false
    let submit = Promise.resolve()
    let followError = ''
    const stream = new VoiceTaskStream({
      read: () => this.host.readSession(this.sessionId, abort.signal),
      subscribe: (after, onEvent, onConnection) => this.host.subscribeSession(this.sessionId, after, onEvent, onConnection),
    }, recorder.callId, (text, speak, id, sourceSeq) => connection.append(text, speak, id, sourceSeq), (activity, error) => {
      this.update({ activity, ...(error || this.state.error === followError ? { error } : {}) })
      followError = error
    })
    this.stop = () => {
      void this.writer?.flush()
      void this.diagnostics.flush()
      abort.abort()
      stream.stop()
    }
    this.update({ ...initialVoiceState, phase: 'connecting' })

    const admission = new VoiceAdmission(recorder, () => stream.question(), (task, text, context) => {
      submit = submit.then(async () => {
        if (abort.signal.aborted) {
          return
        }
        trace('admission_start', { request_id: task.id, user_turn_id: task.id, detail: 'agent input' })
        const contexts = [{ type: 'voice' as const, id: task.callId, request_id: task.id, text: context }]
        for (let attempt = 0; ; attempt++) {
          try {
            await this.host.sendTask(this.sessionId, text, contexts, abort.signal)
            break
          } catch (error) {
            if (attempt || abort.signal.aborted || (error instanceof Error && 'status' in error && Number(error.status) < 500)) {
              throw error
            }
          }
        }
        admission.accepted(task.id)
        trace('admitted', { request_id: task.id, user_turn_id: task.id })
        if (abort.signal.aborted) {
          return
        }
        this.update({ error: '' })
        connection.append(`Agent request accepted: ${JSON.stringify({ request: text, status: 'admitted' })}`, false, task.delegationId)
        stream.follow(task)
        this.refresh()
      }).catch((error: Error) => {
        if (abort.signal.aborted) {
          return
        }
        connection.append(`Could not confirm agent input: ${error.message}`, true, task.delegationId)
        this.update({ error: error.message })
      })
    })

    this.sendText = (text) => {
      if (abort.signal.aborted || this.state.phase !== 'listening' || !text.trim()) {
        return false
      }
      const message = recorder.acceptText(text.trim())
      this.host.transcript?.(message, true)
      this.writer?.append(message, true)
      this.update({ transcript: recorder.lines })
      const id = crypto.randomUUID()
      admission.begin(id)
      admission.transcript({ type: 'transcript_done', role: 'user', text: message.text, userTurnId: id }, message.id)
      admission.delegate({ type: 'delegation', id, userTurnId: id, text: message.text }, false)
      return true
    }

    let connection: VoiceConnection
    try {
      connection = new VoiceConnection((event) => {
        if (this.connection !== connection) {
          return
        }
        if (event.type === 'closed' || event.type === 'error') {
          const error = event.type === 'error' && !abort.signal.aborted ? event.message : ''
          this.stop()
          connection.dispose()
          this.connection = undefined
          this.update({ ...initialVoiceState, phase: error ? 'error' : 'off', error })
          return
        }
        const triggerBargeIn = (userTurnId?: string) => {
          const recentlyEnded = assistantEndedAt > 0 && performance.now() - assistantEndedAt <= 250
          if (bargeInActive || (!assistantSpeaking && !recentlyEnded)) {
            return
          }
          assistantSpeaking = false
          assistantEndedAt = 0
          interruptedAssistantMessageId = lastAssistantMessageId
          bargeInActive = true
          connection.duckPlayback()
          trace('barge_in_started', { user_turn_id: userTurnId })
        }
        const beginAssistantSpeech = () => {
          bargeInActive = false
          interruptedAssistantMessageId = undefined
          assistantEndedAt = 0
          assistantSpeaking = true
          connection.restorePlayback()
        }
        if (event.type === 'transcript' || event.type === 'transcript_done') {
          const message = recorder.accept(event)
          if (event.type === 'transcript_done' && event.role === 'assistant') {
            assistantSpeaking = false
            assistantEndedAt = bargeInActive ? 0 : performance.now()
            bargeInActive = false
          }
          if (message) {
            if (event.type === 'transcript') {
              if (message.role === 'user') {
                triggerBargeIn(event.userTurnId)
              } else if (message.role === 'assistant') {
                lastAssistantMessageId = message.id
                if (message.id !== interruptedAssistantMessageId) {
                  beginAssistantSpeech()
                }
              }
            }
            if (!transcripts.has(message.id)) {
              trace('transcript_started', { event_id: message.id, detail: message.role })
              transcripts.add(message.id)
            }
            if (event.type === 'transcript_done') {
              trace('transcript_final', { event_id: message.id, detail: message.role })
            }
            admission.transcript(event, message.id)
            this.host.transcript?.(message, event.type === 'transcript_done')
            this.writer?.append(message, event.type === 'transcript_done')
            this.update({ transcript: recorder.lines })
          }
        }
        if (abort.signal.aborted) {
          return
        }
        switch (event.type) {
          case 'ready': {
            this.update({ phase: 'listening', analyser: connection.analyser, outputAnalyser: connection.outputAnalyser })
            stream.start()
            break
          }
          case 'turn_started':
            if (event.role === 'user') {
              triggerBargeIn(event.userTurnId)
              admission.begin(event.userTurnId)
            } else if (event.role === 'assistant') {
              beginAssistantSpeech()
            }
            break
          case 'delegation':
            admission.delegate(event)
            break
        }
      }, trace, this.host)
      this.connection = connection
      void connection.start(this.sessionId, () => stream.context()).catch((error: Error) => {
        if (abort.signal.aborted) {
          return
        }
        connection.dispose()
        this.connection = undefined
        this.stop()
        this.update({ ...initialVoiceState, phase: 'error', error: error.message })
      })
    } catch (error) {
      this.stop()
      this.update({ ...initialVoiceState, phase: 'error', error: `Voice couldn't start: ${(error as Error).message}` })
    }
  }

  end = () => {
    if (!this.connection) {
      this.dismiss()
      return
    }
    this.stop()
    this.update({ phase: 'ending', muted: true })
    this.connection?.end()
  }

  dismiss = () => {
    this.stop()
    this.connection?.dispose()
    this.connection = undefined
    this.update(initialVoiceState)
  }

  mute = () => {
    const muted = !this.state.muted
    this.connection?.mute(muted)
    this.update({ muted })
  }

  muteSpeaker = () => {
    const speakerMuted = !this.state.speakerMuted
    this.connection?.muteSpeaker(speakerMuted)
    this.update({ speakerMuted })
  }

  dispose() {
    this.onState = () => {}
    this.stop()
    this.connection?.dispose()
    this.connection = undefined
  }
}

export type VoiceHandle = VoiceState & Pick<VoiceSession, 'start' | 'end' | 'dismiss' | 'mute' | 'muteSpeaker'>
