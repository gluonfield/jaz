import type { ACPPermission, Attachment, Bot, BotActivity, BotActivityEvent, BotAvatar, BotColor, BotFileName, BotOwed, BotOwedThread, BotShape, BotThreadActivity, MCPAppEvent, MCPEntrypoint, MessageDelivery, SessionEvent } from '@/lib/api/types'
import { contextChips, messageContexts } from '@/lib/messageBlocks'
import { completedAppResults, type AppToolResult } from '@/lib/appTool'
import type { ComposerContext, ReplyTarget } from '@/lib/messageContext'
import { messageText } from '@/lib/messageText'
import { isPresentedApp } from '@/lib/mcpApps'
import { transcriptMessageKey, type TranscriptMessage } from '@/lib/outbox'
import type { Reaction } from '@/lib/reactions'
import { eventAnchor, messageAnchor, messageReply } from '@/lib/reply'
import { sessionEventCoalesceKey } from '@/lib/sessionEvents'
import { hasPermissionSurface } from '@/lib/sessionPermissions'

export const BOT_SHAPES: BotShape[] = ['circle', 'blob', 'squircle', 'pill', 'triangle', 'hex', 'cloud', 'drop']

// Fills bright enough to carry dark eyes on both themes.
export const BOT_COLORS: Record<BotColor, string> = {
  white: '#f4f4f5',
  brown: '#c08b5c',
  red: '#f45d5d',
  orange: '#f98c46',
  amber: '#f6c443',
  green: '#5bcb72',
  teal: '#37c6b4',
  blue: '#58a0f8',
  purple: '#a682f6',
  pink: '#f47fbf',
  gray: '#a3a3ad',
}

// What a bot's face acts out. Waiting on the person wins over working, and a
// working or failed bot shows that even while its routines wait for the
// person to come back.
export type BotMood = 'idle' | 'thinking' | 'working' | 'waiting' | 'failed' | 'away'

export function botMood(bot: Pick<Bot, 'status' | 'waiting' | 'thinking' | 'working' | 'away'>): BotMood {
  if (bot.waiting) {
    return 'waiting'
  }
  if (bot.status === 'running' || bot.working?.length) {
    return bot.thinking ? 'thinking' : 'working'
  }
  if (bot.status === 'error') {
    return 'failed'
  }
  return bot.away ? 'away' : 'idle'
}

export type TaskGroup = 'Active' | 'Blocked' | 'Done' | 'Stopped'

export function taskState(task: Pick<BotOwed, 'status' | 'moving' | 'blocked' | 'stalled' | 'threads'>): [label: string, group: TaskGroup] {
  if (task.status === 'completed') return ['Done', 'Done']
  if (task.status === 'cancelled') return ['Dropped', 'Stopped']
  if (task.status === 'stopped') return ['Stopped', 'Stopped']
  if (task.status === 'waiting_for_user') return ['Waiting for you', 'Blocked']
  if (task.blocked) return ['Waiting on another task', 'Blocked']
  if (task.moving) return ['Working', 'Active']
  if (task.threads?.some((thread) => thread.state === 'finished' || thread.state === 'failed')) return ['Not delivered yet', 'Active']
  if (task.stalled) return ['Needs follow-up', 'Active']
  return [task.status === 'pending' ? 'Not started' : 'In progress', 'Active']
}

export function taskName(task: Pick<BotOwed, 'name' | 'request'>): string {
  const named = task.name?.trim()
  if (named) return named
  const firstLine = task.request
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? task.request
  const concise = firstLine.split(/;\s*done when\b/i, 1)[0]?.replace(/\s+/g, ' ').trim()
  return concise || firstLine.replace(/\s+/g, ' ').trim() || task.request
}

// A task's text in a couple of lines: its whole sentences while they fit,
// else its whole words.
export function taskBrief(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  if (line.length <= 180) return line
  const cut = line.slice(0, 181)
  return cut.match(/^.{60,}[.!?](?= )/)?.[0] ?? `${cut.replace(/\s+\S*$/, '')}…`
}

export type TaskRow = { id: string; title: string; step: string; at?: string; task?: BotOwed; form?: SessionEvent }

export function taskSections(botName: string, activity: { owed: BotOwed[]; items: BotActivity[]; questions: SessionEvent[] }) {
  const waiting: TaskRow[] = []
  const working: TaskRow[] = []
  const resolved: TaskRow[] = []
  const stopped: TaskRow[] = []
  const forms = new Map(activity.questions.map((event) => [event.seq, event]))
  const add = (task: BotOwed, at = task.opened_at) => {
    const [label, group] = taskState(task)
    const form = task.question_seq ? forms.get(task.question_seq) : undefined
    if (form) forms.delete(form.seq)
    const title = taskName(task)
    const answered = form?.permission?.status === 'selected'
    const question = form?.permission?.questions?.[0]?.question || task.question
    const step = answered ? 'Answer received' : question || task.next || (task.request !== title ? task.request : label)
    const row = { id: String(task.id), title, step, at, task, form }
    if (group === 'Stopped') stopped.push(row)
    else if (group === 'Done') resolved.push(row)
    else if (!answered && task.status === 'waiting_for_user') waiting.push(row)
    else working.push(row)
  }
  for (const task of activity.owed) add(task)
  for (const item of activity.items) {
    if (item.kind === 'task') add(item.task, item.at)
  }
  for (const form of forms.values()) {
    const permission = form.permission
    if (!permission?.questions?.length || permission.status !== 'pending') continue
    const fields = permission.questions
    const step = fields.length > 1 ? fields.length + ' questions' : botName
    waiting.push({ id: permission.id, title: fields[0].question, step, at: form.at, form })
  }
  return { waiting, working, resolved, stopped }
}

export type ConnectedTaskThread = {
  id: string
  depth: number
  thread?: BotOwedThread
  activity?: BotThreadActivity
}

type ConnectedEdge = Omit<ConnectedTaskThread, 'depth'>

// Every thread connected to a task in display order: directly linked threads
// plus any descendant threads spawned under them (from parent_id and
// activity.started), deduplicated and cycle-safe so each thread appears once.
export function connectedTaskThreads(
  task: Pick<BotOwed, 'threads'>,
  started: Record<string, BotThreadActivity[]> = {},
): ConnectedTaskThread[] {
  const directById = new Map<string, BotOwedThread>()
  const uniqueDirect: BotOwedThread[] = []
  for (const raw of task.threads ?? []) {
    const id = raw.id.trim()
    if (!id || directById.has(id)) continue
    const normalized = id === raw.id ? raw : { ...raw, id }
    directById.set(id, normalized)
    uniqueDirect.push(normalized)
  }
  if (!uniqueDirect.length) return []

  const childrenByParent = new Map<string, Map<string, ConnectedEdge>>()
  const record = (parentId: string, edge: ConnectedEdge) => {
    if (!parentId || edge.id === parentId) return
    let children = childrenByParent.get(parentId)
    if (!children) {
      children = new Map()
      childrenByParent.set(parentId, children)
    }
    if (!children.has(edge.id)) children.set(edge.id, edge)
  }

  for (const [rawParentId, items] of Object.entries(started)) {
    const parentId = rawParentId.trim()
    for (const item of items ?? []) {
      const childId = item.thread_id?.trim()
      if (!childId) continue
      record(parentId, { id: childId, thread: directById.get(childId), activity: item })
    }
  }
  for (const thread of uniqueDirect) {
    const parentId = thread.parent_id?.trim()
    if (parentId) record(parentId, { id: thread.id, thread })
  }

  const nestedChildIds = new Set<string>()
  const scannedParents = new Set<string>()
  const queue = uniqueDirect.map((thread) => thread.id)
  for (let i = 0; i < queue.length; i++) {
    const parentId = queue[i]
    if (scannedParents.has(parentId)) continue
    scannedParents.add(parentId)
    for (const childId of childrenByParent.get(parentId)?.keys() ?? []) {
      nestedChildIds.add(childId)
      queue.push(childId)
    }
  }

  const rows: ConnectedTaskThread[] = []
  const visited = new Set<string>()
  const append = (entry: ConnectedEdge, depth: number) => {
    if (visited.has(entry.id)) return
    visited.add(entry.id)
    rows.push({ ...entry, depth })
    for (const child of childrenByParent.get(entry.id)?.values() ?? []) {
      append(child, depth + 1)
    }
  }

  for (const thread of uniqueDirect) {
    if (!nestedChildIds.has(thread.id)) append({ id: thread.id, thread }, 0)
  }
  for (const thread of uniqueDirect) {
    if (!visited.has(thread.id)) append({ id: thread.id, thread }, 0)
  }
  return rows
}

// What a bot's identity files are called on screen.
export const BOT_FILE_LABELS: Record<BotFileName, string> = { 'BOTS.md': 'Instructions', 'MEMORY.md': 'Memory' }

export function botDocumentLabel(label: string): string {
  switch (label.toLowerCase()) {
    case 'bots.md':
    case 'agents.md':
    case 'agents':
    case 'bots':
    case 'instructions':
      return BOT_FILE_LABELS['BOTS.md']
    case 'memory.md':
    case 'memory':
      return BOT_FILE_LABELS['MEMORY.md']
    default:
      return 'document'
  }
}

// A bot's colour drawn as text or marks: mixed toward ink, so white and the
// pale colours stay readable in either theme.
export function botInk(color: BotColor): string {
  return `color-mix(in oklab, ${BOT_COLORS[color]} 65%, var(--color-ink))`
}

const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)]

// A random face skips the neutral white and gray.
const VIVID = (Object.keys(BOT_COLORS) as BotColor[]).filter((color) => color !== 'white' && color !== 'gray')

export function randomAvatar(): BotAvatar {
  return { shape: pick(BOT_SHAPES), color: pick(VIVID) }
}

const LAST_BOT_KEY = 'jaz.lastBot'
const lastBotStorageKey = (workspaceId?: string) =>
  workspaceId && workspaceId !== 'local' ? `${LAST_BOT_KEY}:${workspaceId}` : LAST_BOT_KEY

// The Bots tab returns to the chat the user left, as Chat returns to its thread.
export const lastBotId = (workspaceId?: string) =>
  localStorage.getItem(lastBotStorageKey(workspaceId)) ?? undefined
export const rememberBot = (id: string, workspaceId?: string) =>
  localStorage.setItem(lastBotStorageKey(workspaceId), id)

const TARGET_PREFIX = 'bot:'

export const botTarget = (id: string) => `${TARGET_PREFIX}${id}`

export function botIdFromTarget(target: string): string | undefined {
  return target.startsWith(TARGET_PREFIX) ? target.slice(TARGET_PREFIX.length) : undefined
}

export function pinOrder(bots: Bot[]): string[] {
  return bots
    .filter((bot) => bot.pinned)
    .toSorted((a, b) => (a.pinned ?? 0) - (b.pinned ?? 0) || a.name.localeCompare(b.name))
    .map((bot) => bot.id)
}

// Pinned tiles in pin order and the list below by activity. Mid-drag every
// bot shows where it would land, and the dragged bot is also left hidden where
// it started once its preview moves to the other section, because the element
// a drag starts from must stay mounted for it to end.
export function dragSections<T extends Bot>(bots: T[], pins: string[], drag?: { id: string; pins: string[] }) {
  const shown = drag?.pins ?? pins
  const tiles = shown.flatMap((id) => bots.find((bot) => bot.id === id) ?? []).map((bot) => ({ bot, hidden: false }))
  const rows = bots
    .filter((bot) => !shown.includes(bot.id))
    .toSorted((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .map((bot) => ({ bot, hidden: false }))
  const source = drag && bots.find((bot) => bot.id === drag.id)
  if (source && pins.includes(source.id) !== drag.pins.includes(source.id)) {
    const origin = pins.includes(source.id) ? tiles : rows
    origin.push({ bot: source, hidden: true })
  }
  return { tiles, rows }
}

// The pins with id moved beside target, after it when `after`; with no
// target, id joins the end unless it is already pinned.
export function placePin(pins: string[], id: string, target: string | undefined, after: boolean): string[] {
  if (target === id || (!target && pins.includes(id))) return pins
  const others = pins.filter((other) => other !== id)
  const at = target ? others.indexOf(target) + Number(after) : others.length
  return [...others.slice(0, at), id, ...others.slice(at)]
}

// A group wears its first two members' faces, falling back to its own.
export function botAvatars(bot: Bot, bots: Bot[]): BotAvatar[] {
  if (bot.kind === 'bot') return [bot.avatar]
  const members = (bot.members ?? [])
    .flatMap((id) => bots.find((member) => member.id === id)?.avatar ?? [])
    .slice(0, 2)
  return members.length ? members : [bot.avatar]
}

// `anchor` is the key a reply names a message by; `reply` the earlier message a
// sent one answers; `reactions` the emoji it was given.
export type ChatEntry = { localId?: string; eventSeq?: number; seq?: number; anchor?: string; reactions?: Reaction[] } & (
  | { kind: 'user'; key: string; at: string; text: string; contexts?: ComposerContext[]; attachments?: Attachment[]; attachmentSessionId?: string; delivery?: MessageDelivery; reply?: ReplyTarget }
  | { kind: 'bot'; key: string; at: string; botId?: string; name: string; text: string }
  | { kind: 'activity'; key: string; at: string; event: SessionEvent }
  | { kind: 'app'; key: string; at: string; app: MCPAppEvent }
  | { kind: 'deliverable'; key: string; at: string; result: AppToolResult }
  | { kind: 'artifact'; key: string; at: string; event: SessionEvent }
  | { kind: 'question'; key: string; at: string; event: SessionEvent; answer?: ACPPermission }
)

type ChatTurn = {
  at: string
  user: boolean
  activity?: BotActivityEvent
}

export type BotWork = { doing?: string; more?: number }

// A bot's chat, read from its thread: what people typed, what bots
// sent with send_message, spoken turns, presented apps, answered questions, and
// activity rows. Lookups and work for other bots stay private.
// A bot's turn opens when the person speaks to it or an activity, such as a
// routine or another bot's message, starts work; messaging another bot or a
// change to its files does not.
export function opensBotTurn(event: SessionEvent): boolean {
  return event.room_message?.speaker === 'user' || (!!event.bot_activity && !QUIET_ACTIVITY.has(event.bot_activity.kind))
}

const QUIET_ACTIVITY = new Set<BotActivityEvent['kind']>(['message_sent', 'file_changed', 'file_edited'])

export function botChat(
  messages: TranscriptMessage[],
  events: SessionEvent[],
  self: { id: string; name: string },
  entrypoints: MCPEntrypoint[],
): { entries: ChatEntry[]; work: BotWork; waiting: boolean } {
  const spoken = new Set(events.flatMap(({ voice }) =>
    voice?.role === 'user' ? [JSON.stringify([voice.call_id, voice.text])] : [],
  ))
  type UserMessage = { at: string; message: TranscriptMessage; event?: never }
  const saved: UserMessage[] = []
  const pending: UserMessage[] = []
  for (const message of messages) {
    if (message.role !== 'user' || !message.from_user) continue
    const list = message.outbox && !message.outbox.savedAt ? pending : saved
    list.push({ at: message.outbox?.savedAt ?? message.created_at, message })
  }
  const items = [
    ...saved,
    ...events.map((event) => ({ at: event.voice?.at ?? event.at, message: undefined, event })),
  ]
  // A room already has a single event order. Only interleave independent timelines.
  if (saved.length || events.some((event) => event.voice)) {
    items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  }
  items.push(...pending)
  const presentedApps = new Set(events.flatMap(({ session_id, artifact }) =>
    session_id === self.id && artifact?.kind === 'app' && artifact.presented ? [artifact.app.id] : [],
  ))
  const entries: ChatEntry[] = []
  const questions = new Map<string, Extract<ChatEntry, { kind: 'question' }>>()
  const answers = new Map<string, ACPPermission>()
  let turn: ChatTurn | undefined
  for (const { at, message, event } of items) {
    if (message) {
      turn = { at, user: true }
      const text = messageText(message)
      if (message.blocks?.some((block) => block.type === 'voice_context' && spoken.has(JSON.stringify([block.id, text])))) continue
      entries.push({
        kind: 'user', key: transcriptMessageKey(message), at, text,
        contexts: messageContexts(message),
        attachments: message.blocks?.filter((block) => block.type === 'attachment'),
        attachmentSessionId: self.id,
        localId: message.outbox?.id,
        delivery: message.delivery,
        anchor: messageAnchor(message),
        reply: messageReply(message),
        reactions: message.reactions,
      })
      continue
    }
    const key = sessionEventCoalesceKey(event) || `${event.session_id}:${event.source_seq ?? event.seq ?? at}`
    const source = { key, at, eventSeq: event.seq }
    const room = event.room_message
    const activity = event.bot_activity
    if (opensBotTurn(event)) {
      turn = activity ? { at, user: false, activity } : { at, user: true }
    }
    if (room) {
      const said = { ...source, seq: event.source_seq ?? event.seq, anchor: eventAnchor(event), reactions: event.reactions, text: room.text }
      if (room.speaker === 'user') {
        const contexts = contextChips(room.contexts, key)
        entries.push({ ...said, kind: 'user', contexts, attachments: room.attachments, attachmentSessionId: self.id })
      }
      else entries.push({ ...said, kind: 'bot', botId: room.bot_id, name: room.name })
    } else if (event.voice) {
      const voice = event.voice
      const said = { ...source, key: voice.call_id + ':' + voice.id, text: voice.text }
      if (voice.role === 'user') entries.push({ ...said, kind: 'user' })
      else entries.push({ ...said, kind: 'bot', botId: self.id, name: self.name })
    } else if (activity) {
      if (activity.kind === 'unreachable' || activity.kind === 'file_changed' || activity.kind === 'file_edited') entries.push({ kind: 'activity', ...source, event })
    } else if (event.type === 'mcp_app' && event.mcp_app && (event.mcp_app.presented || turn?.user || turn?.activity?.kind === 'routine') && isPresentedApp(event.mcp_app, entrypoints)) {
      entries.push({ kind: 'app', ...source, app: event.mcp_app })
    } else if (event.type === 'artifact' && event.artifact?.presented) {
      entries.push({ kind: 'artifact', ...source, event })
    } else if (event.type === 'acp_tool') {
      for (const { id, result } of completedAppResults(event, self.id)) {
        if ('app' in result && presentedApps.has(result.app.id)) continue
        entries.push({ kind: 'deliverable', ...source, key: `app:${id}`, result })
      }
    } else if (event.type === 'permission_request' && event.permission && hasPermissionSurface(event.permission)) {
      // A question asked again replaces its card; the latest one is answered.
      const asked = questions.get(event.permission.id)
      if (asked) {
        asked.event = event
      } else {
        const entry = { kind: 'question' as const, ...source, key: `question:${event.permission.id}`, event }
        questions.set(event.permission.id, entry)
        entries.push(entry)
      }
    } else if (event.type === 'permission_response' && event.permission) {
      answers.set(event.permission.id, event.permission)
    } else if (event.loop_created || event.type === 'agent_switch') {
      entries.push({ kind: 'activity', ...source, event })
    }
  }
  for (const [id, entry] of questions) entry.answer = answers.get(id)
  // A bot held on the user's answer to its question is waiting, not working.
  const waiting = [...questions.values()].some((entry) => !entry.answer)
  return { entries, work: { doing: busyWith(turn?.activity) }, waiting }
}

// What a bot's running subtasks have it doing, said as one person doing
// several things at once.
export function subtasksDoing(activeTitles: string[]): BotWork | undefined {
  if (!activeTitles.length) return
  const titles = activeTitles.map(shortWorkTitle).filter(Boolean).slice(0, 2)
  if (!titles.length) return { doing: activeTitles.length === 1 ? 'working on a thread' : `working on ${activeTitles.length} threads` }
  return { doing: `working on ${titles.join(', ')}`, more: activeTitles.length - titles.length }
}

const titleSegments = new Intl.Segmenter()
// Titles join into one sentence that the working line ends with one ellipsis,
// so each drops its own trailing punctuation and ellipses.
const titleEnd = /[\s"'([,:;.…–—-]+$/
const pathStart = /(?:[a-z][\w+.-]*:)?(?:[\p{L}\p{N}_.~%+-]+[\\/]+|[\\/]+(?=\S))|[\p{L}\p{N}_.-]*\.[a-z][\w-]*\b/iu

function shortWorkTitle(title: string): string {
  const line = title.trimStart().split(/\r\n?|\n/, 1)[0]
  const clean = line
    .replace(/^\s*(?:#{1,6}|>|[-+*]|\d+[.)])\s+/, '')
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(`+)(.+?)\1/g, (code, _delimiter, content: string) => pathStart.test(content) ? '' : code)
    .split(pathStart, 1)[0]
    .replace(/[`*]|\b_+|_+\b|~~/g, '')
    .replace(/\s+/g, ' ')
    .trimStart()
    .replace(titleEnd, '')
  const segments = Array.from(titleSegments.segment(clean), ({ segment }) => segment)
  if (segments.length <= 26) return clean
  const prefix = segments.slice(0, 25).join('')
  return (prefix.replace(/\s+\S*$/, '') || prefix).replace(titleEnd, '')
}

function busyWith(activity?: BotActivityEvent): string | undefined {
  if (!activity) return
  const label = shortWorkTitle(activity.label)
  if (!label) return
  switch (activity.kind) {
    case 'message_received':
      return `working on ${label}'s message`
    case 'routine':
      return `running ${label}`
  }
  return undefined
}
