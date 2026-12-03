/// Tracks assistant speech and caller barge-in transitions across FramelessBidi,
/// Public Live (delta-only transcripts), and Claude voice.
export class VoiceBargeInTracker {
  private static readonly postTurnWindowMs = 250
  private static readonly deltaSpeakingTtlMs = 1500

  private assistantTurnActive = false
  private assistantDeltaAt = 0
  private assistantEndedAt = 0
  private lastAssistantMessageId?: string
  private interruptedAssistantMessageId?: string
  private bargeInActive = false

  constructor(private now: () => number = () => performance.now()) {}

  onUserTurnStarted(): boolean {
    return this.triggerIfNeeded()
  }

  onAssistantTurnStarted(): boolean {
    return this.beginAssistantSpeech(true)
  }

  onTranscript(role: 'user' | 'assistant', messageId: string): { bargeIn: boolean; restorePlayback: boolean } {
    if (role === 'user') {
      return { bargeIn: this.triggerIfNeeded(), restorePlayback: false }
    }
    this.lastAssistantMessageId = messageId
    if (messageId !== this.interruptedAssistantMessageId) {
      return { bargeIn: false, restorePlayback: this.beginAssistantSpeech(false) }
    }
    return { bargeIn: false, restorePlayback: false }
  }

  onAssistantTurnFinished(): void {
    this.assistantTurnActive = false
    this.assistantDeltaAt = 0
    this.assistantEndedAt = this.bargeInActive ? 0 : this.now()
    this.bargeInActive = false
  }

  private isAssistantActiveOrJustEnded(): boolean {
    if (this.assistantTurnActive) return true
    const current = this.now()
    if (this.assistantDeltaAt > 0 && current - this.assistantDeltaAt <= VoiceBargeInTracker.deltaSpeakingTtlMs) {
      return true
    }
    return this.assistantEndedAt > 0 && current - this.assistantEndedAt <= VoiceBargeInTracker.postTurnWindowMs
  }

  private triggerIfNeeded(): boolean {
    if (this.bargeInActive || !this.isAssistantActiveOrJustEnded()) {
      return false
    }
    this.assistantTurnActive = false
    this.assistantDeltaAt = 0
    this.assistantEndedAt = 0
    this.interruptedAssistantMessageId = this.lastAssistantMessageId
    this.bargeInActive = true
    return true
  }

  private beginAssistantSpeech(explicitTurn: boolean): boolean {
    this.bargeInActive = false
    this.interruptedAssistantMessageId = undefined
    this.assistantEndedAt = 0
    if (explicitTurn) {
      this.assistantTurnActive = true
    } else {
      this.assistantDeltaAt = this.now()
    }
    return true
  }
}
