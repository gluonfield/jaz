// The transcript's timeline model: turns raw history (messages + coalesced
// events) into the ordered, filtered, grouped items the Transcript component
// renders. Pure data — no JSX — so the component can memoize one buildTimeline
// call per data change.
import type { ACPEvent, ACPPermission, MCPEntrypoint, MCPInvocation, SessionEvent } from '@/lib/api/types'
import type { TranscriptMessage } from '@/lib/outbox'
import { isPresentedApp } from '@/lib/mcpApps'
import { taskSurfaceFromEvent } from '@/lib/taskSurface'
import { messageText } from '@/lib/messageText'
import { isParentChildACPEvent, sessionEventCoalesceKey } from '@/lib/sessionEvents'
import { appDeliverable, type AppDeliverable } from '@/components/session/appTool'
import { mcpInvocation, type DisplayToolCall } from './toolPresentation'
import { hasPermissionSurface, normalized } from './TranscriptUtils'

export type TimelineItem =
  | { kind: 'message'; message: TranscriptMessage; at: number }
  | { kind: 'event'; event: SessionEvent; eventIndex: number; at: number; showHeader: boolean; collapseVoice?: boolean }
  | {
      kind: 'activity'
      entries: ActivityEntry[]
      at: number
      key: string
      header?: ActivityHeader
    }
  // An app the agent saved: a deliverable, shown outside the folded work.
  | { kind: 'app'; result: AppDeliverable; at: number; key: string }

export type ActivityEntry =
  | { kind: 'thought'; text: string; key: string }
  | { kind: 'commentary'; text: string; key: string }
  | { kind: 'tool'; call: DisplayToolCall; key: string }

export interface ActivityHeader {
  agent: string
  title?: string
  at: string
}

type EventTimelineItem = Extract<TimelineItem, { kind: 'event' }>
type ActivityEventItem = EventTimelineItem & { event: SessionEvent & { acp: ACPEvent } }

function toolActivityKey(source: string, callId: string): string {
  return `tool-${source}:${callId}`
}

// Messages the person sends in a row, before anything answers, open one turn
// together.
export interface Turn {
  openers: TimelineItem[]
  items: TimelineItem[]
}

function hasWorkingStatusSurface(event: SessionEvent): boolean {
  return Boolean(event.acp && normalized(event.acp.state) === 'running')
}

// A running status whose only surface is the live "working" indicator — no
// content, thought, tools, error, or plan yet. It anchors to the bottom while
// live rather than sitting in the chronological flow.
function isWorkingStatusOnly(event: SessionEvent): boolean {
  return (
    event.type === 'acp' &&
    hasWorkingStatusSurface(event) &&
    !taskSurfaceFromEvent(event) &&
    !event.content &&
    !event.acp?.thought &&
    !event.acp?.error &&
    !event.acp?.tool_calls?.length
  )
}

function hasVisibleACPSurface(event: SessionEvent): boolean {
  const acp = event.acp
  if (!acp) return false
  const hasTaskSurface = Boolean(taskSurfaceFromEvent(event))
  if (isParentChildACPEvent(event)) {
    return event.type === 'acp' && hasTaskSurface
  }
  return Boolean(
    event.content ||
      acp.images?.length ||
      acp.thought ||
      acp.error ||
      acp.tool_calls?.length ||
      hasTaskSurface ||
      hasWorkingStatusSurface(event),
  )
}

function itemTime(value: string | undefined): number {
  const parsed = Date.parse(value ?? '')
  return Number.isNaN(parsed) ? 0 : parsed
}

// Head-only merge of two ordered streams preserves each stream's internal
// order even when timestamps are unreliable.
function mergeTimeline(
  messages: TranscriptMessage[],
  events: { event: SessionEvent; index: number }[],
): TimelineItem[] {
  const out: TimelineItem[] = []
  let i = 0
  let j = 0
  while (i < messages.length || j < events.length) {
    const message = messages[i]
    const entry = events[j]
    if (!entry || (message && itemTime(message.created_at) <= itemTime(entry.event.at))) {
      out.push({ kind: 'message', message, at: itemTime(message.created_at) })
      i += 1
    } else {
      out.push({
        kind: 'event',
        event: entry.event,
        eventIndex: entry.index,
        at: itemTime(entry.event.at),
        showHeader: false,
      })
      j += 1
    }
  }
  return out
}

function isActivityEvent(item: TimelineItem): item is ActivityEventItem {
  if (item.kind !== 'event') return false
  const event = item.event
  return Boolean(
    event.acp &&
      (!event.content || event.acp.assistant_phase === 'commentary') &&
      !event.acp.images?.length &&
      !event.permission &&
      !event.acp.error &&
      !taskSurfaceFromEvent(event) &&
      (event.acp.thought || event.acp.tool_calls?.length || event.acp.assistant_phase === 'commentary'),
  )
}

function eventActivityEntries(item: ActivityEventItem): ActivityEntry[] {
  const eventKey = stableEventKey(item.event, item.eventIndex)
  const entries: ActivityEntry[] = []
  if (item.event.acp.assistant_phase === 'commentary' && item.event.content) {
    entries.push({ kind: 'commentary', text: item.event.content, key: `commentary-${eventKey}` })
  }
  if (item.event.acp.thought) {
    entries.push({ kind: 'thought', text: item.event.acp.thought, key: `thought-${eventKey}` })
  }
  for (const call of item.event.acp.tool_calls ?? []) {
    entries.push({ kind: 'tool', call, key: toolActivityKey(item.event.acp.id, call.id) })
  }
  return entries
}

function pluginServer(entry: ActivityEntry) {
  return entry.kind === 'tool' ? mcpInvocation(entry.call)?.server_id : undefined
}

// A tool event carries its call's latest state, so its sequence and time move
// with every update. Its row stands where the call started, or it would jump
// below what came after it and back again.
function placedAt(item: TimelineItem): number {
  const call = item.kind === 'event' && item.event.type === 'acp_tool' ? item.event.acp?.tool_calls?.[0] : undefined
  return itemTime(call?.started_at) || item.at
}

// Moves tool rows up to where they started without reordering the messages
// around them or the replay cursor.
function restoreCallOrder(items: TimelineItem[]) {
  for (const [index, item] of items.entries()) {
    const at = placedAt(item)
    if (at === item.at) continue
    let position = index
    while (position > 0 && placedAt(items[position - 1]) > at) position--
    if (position < index) items.splice(position, 0, ...items.splice(index, 1))
  }
}

function invocationKey(session: string, mcp?: MCPInvocation) {
  return mcp?.invocation_id && JSON.stringify([session, mcp.server_id, mcp.tool, mcp.invocation_id])
}

// A mixed ACP snapshot keeps its answer, images and errors in the event.
// Route its tools through the same grouping and widget matching as standalone calls.
function splitActivity(item: TimelineItem): { row?: TimelineItem; activity?: ActivityEventItem } {
  if (isActivityEvent(item)) return { activity: item }
  if (item.kind !== 'event' || !item.event.acp?.tool_calls?.some((call) => call.mcp) || isParentChildACPEvent(item.event)) {
    return { row: item }
  }
  const { acp } = item.event
  return {
    row: { ...item, event: { ...item.event, acp: { ...acp, tool_calls: undefined } } },
    activity: { ...item, showHeader: false, event: { ...item.event, content: undefined, acp: { ...acp, thought: undefined } } },
  }
}

// Results can precede completion or arrive out of order. Match within one turn.
function groupActivities(items: TimelineItem[]): TimelineItem[] {
  const widgets = new Map<string, EventTimelineItem>()
  const moved = new Set<TimelineItem>()
  for (const item of items) {
    if (item.kind !== 'event') continue
    const { mcp_app: app, session_id } = item.event
    if (!app?.mcp || app.server_id !== app.mcp.server_id || app.tool !== app.mcp.tool) continue
    const key = invocationKey(session_id, app.mcp)
    if (!key) continue
    const previous = widgets.get(key)
    if (previous) moved.add(previous)
    widgets.set(key, item)
  }

  const out: TimelineItem[] = []
  let activity: Extract<TimelineItem, { kind: 'activity' }> | undefined
  let sourceID = ''
  for (const current of items) {
    const { row, activity: item } = splitActivity(current)
    if (row) {
      out.push(row)
      activity = undefined
    }
    if (!item) continue
    const { id, agent, title } = item.event.acp
    for (const [index, entry] of eventActivityEntries(item).entries()) {
      const key = entry.kind === 'tool' && invocationKey(item.event.session_id, entry.call.mcp)
      const widget = key && widgets.get(key)
      if (widget) {
        if (!moved.has(widget)) out.push({ ...widget, at: item.at })
        moved.add(widget)
        activity = undefined
        continue
      }
      if (!activity || sourceID !== id || pluginServer(activity.entries[0]) !== pluginServer(entry)) {
        activity = {
          kind: 'activity',
          entries: [],
          at: item.at,
          key: `activity-${stableEventKey(item.event, item.eventIndex)}-${index}`,
          header: item.showHeader && !index ? { agent, title, at: item.event.at } : undefined,
        }
        out.push(activity)
        sourceID = id
      }
      const entries = activity.entries
      const existing = entry.kind === 'tool' ? entries.findIndex((candidate) => candidate.key === entry.key) : -1
      if (existing >= 0) entries[existing] = entry
      else entries.push(entry)
      activity.at = Math.max(activity.at, item.at)
    }
  }
  return moved.size ? out.filter((item) => !moved.has(item)) : out
}

// A saved app leaves the activity that produced it and follows it as its own
// item, once per call: a call repeated across activities shows where it was
// last reported. A failed save stays behind as an ordinary tool row.
function liftSavedApps(items: TimelineItem[]): TimelineItem[] {
  const last = new Map<string, { entry: ActivityEntry; result: AppDeliverable | null }>()
  for (const item of items) {
    if (item.kind !== 'activity') continue
    for (const entry of item.entries) {
      if (entry.kind !== 'tool') continue
      const result = appDeliverable(entry.call)
      if (result || last.has(entry.key)) last.set(entry.key, { entry, result })
    }
  }
  if (!last.size) return items
  return items.flatMap((item): TimelineItem[] => {
    if (item.kind !== 'activity') return [item]
    const cards: TimelineItem[] = []
    const work: ActivityEntry[] = []
    for (const entry of item.entries) {
      const latest = last.get(entry.key)
      if (latest && latest.entry !== entry) continue
      if (latest?.result) {
        cards.push({ kind: 'app', result: latest.result, at: item.at, key: `app-${entry.key}` })
      } else {
        work.push(entry)
      }
    }
    if (work.length === item.entries.length) return [item]
    return work.length ? [{ ...item, entries: work }, ...cards] : cards
  })
}

function markEventHeaders(items: TimelineItem[], sessionId?: string): void {
  let previousACP = ''
  for (const item of items) {
    if (item.kind !== 'event') {
      if (item.kind === 'message') previousACP = ''
      continue
    }
    const acp = item.event.acp
    if (!acp) {
      previousACP = ''
      continue
    }
    // Own-page events need no byline; a child agent's run is introduced once.
    item.showHeader = Boolean(sessionId && acp.id !== sessionId && acp.id !== previousACP)
    previousACP = acp.id
  }
}

// A turn opens with what started it: the user speaking, or a bot being woken
// by a routine, another bot or a group.
function isUserMessage(item?: TimelineItem): boolean {
  return item?.kind === 'message' && item.message.role === 'user'
}

function opensTurn(item: TimelineItem): boolean {
  if (isUserMessage(item)) return true
  if (item.kind !== 'event') return false
  const activity = item.event.bot_activity
  return item.event.voice?.role === 'user' || (activity !== undefined && activity.kind !== 'message_sent')
}

function splitTurns(items: TimelineItem[]): Turn[] {
  const turns: Turn[] = []
  for (const item of items) {
    const turn = turns.at(-1)
    if (!opensTurn(item)) {
      if (turn) turn.items.push(item)
      else turns.push({ openers: [], items: [item] })
    } else if (turn && !turn.items.length && isUserMessage(item) && isUserMessage(turn.openers.at(-1))) {
      turn.openers.push(item)
    } else {
      turns.push({ openers: [item], items: [] })
    }
  }
  return turns
}

export function isCollapsibleWork(
  item: TimelineItem,
  pendingPermissionIds: Set<string>,
  latestTaskSurfaceIndex: Map<string, number>,
): boolean {
  if (item.kind === 'activity') return !pluginServer(item.entries[0])
  if (item.kind !== 'event') return false
  const event = item.event
  if (event.type === 'artifact') return false
  const phase = event.acp?.assistant_phase
  if (phase === 'commentary') return true
  if (phase === 'partial_answer' || phase === 'final_answer') return false
  if (event.type === 'acp_thought') return true
  if (event.type === 'permission_request') {
    return !event.permission?.questions?.length && !pendingPermissionIds.has(event.permission?.id ?? '')
  }
  const taskSurface = taskSurfaceFromEvent(event)
  if (taskSurface) {
    return event.acp ? latestTaskSurfaceIndex.get(event.acp.id) !== item.eventIndex : false
  }
  return event.type === 'acp' && !event.content
}

export function classifyTurnItems(
  flow: TimelineItem[],
  pendingPermissionIds: Set<string>,
  latestTaskSurfaceIndex: Map<string, number>,
): { workItems: TimelineItem[]; resultItems: TimelineItem[] } {
  const workItems: TimelineItem[] = []
  const resultItems: TimelineItem[] = []
  for (const item of flow) {
    if (isCollapsibleWork(item, pendingPermissionIds, latestTaskSurfaceIndex)) workItems.push(item)
    else resultItems.push(item)
  }
  return { workItems, resultItems }
}

// Everything between raw history and JSX that doesn't depend on render-only
// state (working, tail). The component memoizes one call per data change so
// parent renders and streaming flags don't rebuild the timeline.
export function buildTimeline(
  messages: TranscriptMessage[],
  events: SessionEvent[],
  sessionId: string | undefined,
  groupTurns: boolean,
  entrypoints: MCPEntrypoint[] = [],
) {
  const permissionResolutions = new Map<string, ACPPermission>()
  const latestPermissionRequest = new Map<string, number>()
  const latestTaskSurfaceEvent = new Map<string, number>()
  const latestToolEvent = new Map<string, number>()
  const toolSequences = new Map<string, number>()
  let latestSequence = 0
  events.forEach((event, index) => {
    const sequence = event.seq ?? 0
    latestSequence = Math.max(latestSequence, sequence)
    if (event.type === 'permission_request' && event.permission) {
      latestPermissionRequest.set(event.permission.id, index)
    }
    if (event.type === 'permission_response' && event.permission) {
      permissionResolutions.set(event.permission.id, event.permission)
    }
    const acp = event.acp
    if (acp?.tool_calls) {
      for (const call of acp.tool_calls) {
        const key = toolActivityKey(acp.id, call.id)
        toolSequences.set(key, Math.min(sequence, toolSequences.get(key) ?? sequence))
      }
    }
    if (acp && taskSurfaceFromEvent(event)) {
      latestTaskSurfaceEvent.set(acp.id, index)
    }
    if (event.type === 'acp' && acp?.tool_calls?.length) {
      latestToolEvent.set(acp.id, index)
    }
  })
  const renderedEvents = events
    .map((event, index) => ({ event, index }))
    .filter(({ event, index }) => {
      if (event.type === 'permission_response' || event.type === 'assistant') return false
      if (event.type === 'permission_request' && !hasPermissionSurface(event.permission)) {
        return false
      }
      if (
        event.type === 'permission_request' &&
        event.permission?.id &&
        latestPermissionRequest.get(event.permission.id) !== index
      ) {
        return false
      }
      const acp = event.acp
      const taskSurface = taskSurfaceFromEvent(event)
      if (event.type === 'artifact') return Boolean(event.artifact)
      if (event.type === 'loop_created') return Boolean(event.loop_created)
      if (event.type === 'bot_activity') return Boolean(event.bot_activity)
      if (event.type === 'mcp_app') return Boolean(event.mcp_app && isPresentedApp(event.mcp_app, entrypoints))
      if (!acp) {
        if (taskSurface) return true
        if (event.permission || event.voice) return true
        return Boolean(event.content && (event.type === 'acp_message' || event.type === 'acp'))
      }
      if (!hasVisibleACPSurface(event)) return false
      // This page's own running state has nothing to render — drop the event
      // instead of leaving an empty row.
      if (isWorkingStatusOnly(event) && acp.id === sessionId) return false
      if (taskSurface) {
        const isLatestTaskSurface = latestTaskSurfaceEvent.get(acp.id) === index
        if (!isLatestTaskSurface && !event.content && !acp.tool_calls?.length) return false
      }
      if (event.type === 'acp' && acp.tool_calls?.length && latestToolEvent.get(acp.id) !== index) {
        return Boolean(event.content || taskSurface)
      }
      return true
    })

  const pendingPermissionIds = new Set<string>()
  for (const event of events) {
    if (event.type === 'permission_request' && event.permission?.id) {
      pendingPermissionIds.add(event.permission.id)
    }
    if (event.type === 'permission_response' && event.permission?.id) {
      pendingPermissionIds.delete(event.permission.id)
    }
  }

  const spokenCalls = new Set(events.flatMap((event) => event.voice?.role === 'user' ? [event.voice.call_id] : []))
  const visibleMessages = messages.filter((message) =>
    (message.role === 'user' || message.role === 'assistant') &&
    !message.blocks?.some((block) => block.type === 'voice_context' && spokenCalls.has(block.id)),
  )
  const merged = mergeTimeline(visibleMessages, renderedEvents.filter(({ event }) => !event.voice))
  const spoken = renderedEvents.filter(({ event }) => event.voice)
    .sort((a, b) => itemTime(a.event.voice?.at) - itemTime(b.event.voice?.at))
  for (const { event, index } of spoken) {
    const at = itemTime(event.voice?.at)
    const position = merged.findIndex((item) => item.at > at)
    merged.splice(position < 0 ? merged.length : position, 0, {
      kind: 'event', event, eventIndex: index, at, showHeader: false,
    })
  }
  const isPendingCard = (item: TimelineItem) =>
    item.kind === 'event' &&
    item.event.type === 'permission_request' &&
    !item.event.permission?.questions?.length &&
    pendingPermissionIds.has(item.event.permission?.id ?? '')
  const isWorkingStatusItem = (item: TimelineItem) =>
    item.kind === 'event' && isWorkingStatusOnly(item.event)
  const pendingCards = merged.filter(isPendingCard)
  const workingStatusItems = merged.filter(isWorkingStatusItem)
  const chronologicalItems = merged.filter((item) => !isPendingCard(item) && !isWorkingStatusItem(item))
  // A live "working" indicator next to a question awaiting the user is noise.
  const anchored = [...(pendingPermissionIds.size ? [] : workingStatusItems), ...pendingCards]
  markEventHeaders([...chronologicalItems, ...anchored], sessionId)
  const turns = splitTurns(chronologicalItems)
  const chronological: TimelineItem[] = []
  for (const turn of turns) {
    restoreCallOrder(turn.items)
    turn.items = liftSavedApps(groupActivities(turn.items))
    chronological.push(...turn.openers, ...turn.items)
    const hasWrittenReply = turn.items.some((item) => {
      if (item.kind === 'message') {
        return item.message.role === 'assistant' && Boolean(messageText(item.message).trim())
      }
      return item.kind === 'event' && (item.event.type === 'acp_message' || item.event.type === 'acp') &&
        Boolean(item.event.content?.trim()) && item.event.acp?.assistant_phase !== 'commentary' && item.event.acp?.id === (sessionId ?? item.event.session_id)
    })
    if (!hasWrittenReply) {
      continue
    }
    for (const item of turn.items) {
      if (item.kind === 'event' && item.event.voice?.role === 'assistant') {
        item.collapseVoice = true
      }
    }
  }
  return {
    chronological,
    anchored,
    turns: groupTurns ? turns : [],
    permissionResolutions,
    latestTaskSurfaceEvent,
    pendingPermissionIds,
    toolSequences,
    latestSequence,
  }
}

// Coalesced events keep their latest copy whose seq changes per update; key by
// identity so streamed deltas patch in place instead of remounting.
export function stableEventKey(event: SessionEvent, eventIndex = 0): string {
  const coalesceKey = sessionEventCoalesceKey(event)
  if (coalesceKey) return coalesceKey
  if (
    (event.type === 'acp_message' || event.type === 'acp_thought' || event.type === 'acp_tool') &&
    event.acp?.id
  ) {
    return `${event.type}:${event.acp.id}:${event.session_id}:${eventIndex}`
  }
  return `${event.session_id}:${event.seq ?? 'live'}`
}
