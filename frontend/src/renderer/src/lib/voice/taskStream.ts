import type { SessionEvent, SessionMessages } from '@/lib/api/types'
import { coalesceSessionEvents, mergeSessionEvent } from '@/lib/sessionEvents'
import { historyReplayCursor } from '@/lib/sessionHistory'
import { taskFinished, voiceAgentRunning, voiceReplyChunks, voiceTaskActivity, voiceTaskTerminalSeq, voiceTaskUpdate, type VoiceTask } from '@/lib/voice/delegation'
import { voiceQuestion } from '@/lib/voice/question'
import { voiceChatContext, voiceReplies, voiceThreadEvents, voiceToolContext } from '@/lib/voice/transcript'
import type { VoiceWorkActivity } from '@shared/voice'

type Source = {
  read: () => Promise<SessionMessages>
  subscribe: (
    after: number,
    onEvent: (event: SessionEvent) => void,
    onConnection: (connected: boolean) => void,
    syncedCursor?: () => number,
  ) => () => void
}

export class VoiceTaskStream {
  private snapshot?: SessionMessages
  private liveEvents: SessionEvent[] = []
  private tasks: VoiceTask[] = []
  private completedTask?: VoiceTask
  private stopEvents = () => {}
  private reading?: Promise<void>
  private dirty = false
  private stopped = false
  private disconnected = false
  private lastContext = ''
  private lastMessageSeq = 0
  private lastReplySeq = 0
  private lastTools = ''
  private status?: { activity: VoiceWorkActivity; error: string }
  private retry?: ReturnType<typeof setTimeout>
  private outputTimer?: ReturnType<typeof setTimeout>

  constructor(
    private source: Source,
    private callId: string,
    private append: (text: string, speak: boolean, id?: string, sourceSeq?: number) => void,
    private onState: (activity: VoiceWorkActivity, error: string) => void,
  ) {}

  async context() {
    this.snapshot = await this.source.read()
    this.snapshot.events = coalesceSessionEvents(this.snapshot.events)
    this.lastContext = this.syncIdleContext(this.snapshot)
    this.lastTools = voiceToolContext(this.snapshot)
    return this.lastContext
  }

  start() {
    if (this.stopped || !this.snapshot) {
      return
    }
    this.stopEvents = this.source.subscribe(historyReplayCursor(this.snapshot) ?? 0, (event) => {
      if (this.stopped || !this.snapshot || event.session_id !== this.snapshot.session.id || (event.acp?.id && event.acp.id !== event.session_id)) {
        return
      }
      if (event.type === 'session' || event.type === 'assistant' || event.type === 'user_message') {
        void this.refresh()
        return
      }
      if (event.room_message?.speaker === 'user' && this.tasks.some((task) => !task.user)) {
        void this.refresh()
      }
      if (!event.type.startsWith('acp') && !event.room_message && !event.permission) {
        return
      }
      if (!this.apply(this.snapshot, event)) return
      if (event.seq) this.liveEvents.push(event)
      if (event.type === 'acp_message') {
        this.publish()
        this.outputTimer ??= setTimeout(() => {
          this.outputTimer = undefined
          this.deliver(this.tasks.filter((task) => task.user))
        }, 200)
      } else {
        this.deliver(this.tasks.filter((task) => task.user))
        if (event.type === 'acp' && event.acp?.state === 'idle' && this.snapshot.session.source_type !== 'bot') {
          void this.refresh()
        }
      }
    }, (connected) => {
      if (connected) {
        if (this.disconnected) {
          this.disconnected = false
          void this.refresh()
        }
      } else if (!this.stopped) {
        this.disconnected = true
        this.publish('Reconnecting to agent updates…')
      }
    }, () => historyReplayCursor(this.snapshot) ?? 0)
  }

  follow(task: VoiceTask) {
    this.completedTask = undefined
    this.tasks.push(task)
    this.publish()
    void this.refresh()
  }

  question() {
    return this.snapshot && voiceQuestion(this.snapshot)
  }

  refresh(): Promise<void> {
    this.dirty = true
    if (this.reading) {
      return this.reading
    }
    this.reading = this.read().finally(() => {
      this.reading = undefined
    })
    return this.reading
  }

  private async read() {
    while (this.dirty && !this.stopped) {
      this.dirty = false
      clearTimeout(this.retry)
      const following = [...this.tasks]
      try {
        const snapshot = await this.source.read()
        if (this.stopped) {
          return
        }
        if (this.snapshot?.session.source_type === 'bot' && snapshot.session.title !== this.snapshot.session.title) {
          this.append(`Current chat identity: the user renamed you to ${JSON.stringify(snapshot.session.title)}. This is now your own name.`, false)
        }
        snapshot.events = coalesceSessionEvents(snapshot.events)
        const cursor = historyReplayCursor(snapshot) ?? 0
        this.liveEvents = this.liveEvents.filter((event) => (event.seq ?? 0) > cursor)
        for (const event of this.liveEvents) this.apply(snapshot, event)
        this.snapshot = snapshot
        this.deliver(following.filter((task) => this.tasks.includes(task)), cursor)
      } catch (error) {
        if (!this.stopped) {
          this.publish(`Couldn't follow agent work: ${(error as Error).message}`)
          this.retry = setTimeout(() => void this.refresh(), 1000)
        }
      }
    }
  }

  private apply(snapshot: SessionMessages, event: SessionEvent) {
    if (event.seq && event.seq <= (historyReplayCursor(snapshot) ?? 0)) {
      return false
    }
    snapshot.events = mergeSessionEvent(snapshot.events, event)
    snapshot.latest_event_seq = Math.max(snapshot.latest_event_seq, event.seq ?? 0)
    if (snapshot.replay_cursor !== undefined) snapshot.replay_cursor = Math.max(snapshot.replay_cursor, event.seq ?? 0)
    snapshot.acp_state = event.acp?.state ?? snapshot.acp_state
    snapshot.acp_permissions = event.acp?.permissions ?? snapshot.acp_permissions
    const permission = event.permission
    if (permission) {
      snapshot.acp_permissions = (snapshot.acp_permissions ?? []).filter((existing) => existing.id !== permission.id)
      if (permission.status === 'pending') {
        snapshot.acp_permissions.push(permission)
      }
    }
    return true
  }

  private deliver(tasks: VoiceTask[], fetchedCursor = -1) {
    if (tasks.length && this.outputTimer) {
      clearTimeout(this.outputTimer)
      this.outputTimer = undefined
    }
    const snapshot = this.snapshot!
    const snapshotCoversTerminal = (task: VoiceTask) => fetchedCursor >= 0 && fetchedCursor >= voiceTaskTerminalSeq(task, snapshot)
    const tools = voiceToolContext(snapshot)
    if (tools !== this.lastTools) {
      this.append(tools, false)
      this.lastTools = tools
    }
    const handledTasks = tasks.length > 0
    for (const task of [...tasks]) {
      const update = voiceTaskUpdate(task, snapshot)
      const finished = taskFinished(update)
      const chunks = !finished || update.state === 'completed'
        ? voiceReplyChunks(task, snapshot, finished && update.state === 'completed')
        : []
      for (const chunk of chunks) {
        this.append(chunk.text, true, task.delegationId, chunk.seq)
      }
      const hasOutput = Boolean(task.output?.size)
      const deferEmptyCompletion = !snapshotCoversTerminal(task) && update.state === 'completed' && !hasOutput && snapshot.session.source_type !== 'bot'
      const progress = `${update.state}:${update.text}`
      if (!deferEmptyCompletion && progress !== task.progress) {
        task.progress = progress
        const speak = update.state === 'approval' || update.state === 'failed' || update.state === 'cancelled' || (update.state === 'waiting' && !hasOutput) || (update.state === 'completed' && !hasOutput)
        const text = update.state === 'completed' && hasOutput ? 'Agent work completed.' : `Agent task ${update.state}: ${update.text.slice(0, 12000)}`
        this.append(text, speak, task.delegationId)
      }
      if (finished) {
        if (update.state === 'completed') {
          this.completedTask = task
        }
        this.tasks.splice(this.tasks.indexOf(task), 1)
      }
    }
    let deliveredLateReply = false
    if (!this.tasks.length && this.completedTask) {
      for (const chunk of voiceReplyChunks(this.completedTask, snapshot, true)) {
        deliveredLateReply = true
        this.append(chunk.text, true, this.completedTask.delegationId, chunk.seq)
      }
      if (snapshotCoversTerminal(this.completedTask) && !this.completedTask.output?.size) {
        const update = voiceTaskUpdate(this.completedTask, snapshot)
        const progress = `${update.state}:${update.text}`
        if (update.state === 'completed' && progress !== this.completedTask.progress) {
          this.completedTask.progress = progress
          deliveredLateReply = true
          this.append(`Agent task ${update.state}: ${update.text.slice(0, 12000)}`, true, this.completedTask.delegationId)
        }
      }
    }
    this.publish()
    if (handledTasks || deliveredLateReply) {
      if (!this.tasks.length && !voiceAgentRunning(snapshot)) {
        this.lastContext = this.syncIdleContext(snapshot)
      }
      return
    }
    if (!this.tasks.length && !voiceAgentRunning(snapshot)) {
      const cursors = this.externalCursors(snapshot)
      const hasNewExternal = cursors.messageSeq > this.lastMessageSeq || cursors.replySeq > this.lastReplySeq
      const context = this.syncIdleContext(snapshot, cursors)
      if (hasNewExternal && context !== this.lastContext) {
        this.append(context, false)
      }
      this.lastContext = context
    }
  }

  private syncIdleContext(snapshot: SessionMessages, cursors = this.externalCursors(snapshot)): string {
    this.lastMessageSeq = Math.max(this.lastMessageSeq, cursors.messageSeq)
    this.lastReplySeq = Math.max(this.lastReplySeq, cursors.replySeq)
    return voiceChatContext(snapshot, this.callId)
  }

  private externalCursors(snapshot: SessionMessages): { messageSeq: number; replySeq: number } {
    let messageSeq = 0
    for (const message of snapshot.messages) {
      if ((message.role !== 'user' && message.role !== 'assistant') ||
        message.blocks?.some((block) => block.type === 'voice_context' && block.id === this.callId)) {
        continue
      }
      messageSeq = Math.max(messageSeq, message.seq)
    }
    let replySeq = 0
    for (const { event } of voiceReplies(snapshot, voiceThreadEvents(snapshot))) {
      replySeq = Math.max(replySeq, event.seq ?? 0)
    }
    return { messageSeq, replySeq }
  }

  private publish(error = '') {
    const task = this.tasks.at(-1)
    const activity = task ? voiceTaskActivity(task, this.snapshot!) : null
    if (activity !== this.status?.activity || error !== this.status?.error) {
      this.status = { activity, error }
      this.onState(activity, error)
    }
  }

  stop() {
    this.stopped = true
    this.stopEvents()
    clearTimeout(this.retry)
    clearTimeout(this.outputTimer)
  }
}
