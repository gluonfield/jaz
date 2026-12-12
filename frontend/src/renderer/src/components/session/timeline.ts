// The transcript's timeline model: turns raw history (messages + coalesced
// events) into the ordered, filtered, grouped items the Transcript component
// renders. Pure data — no JSX — so the component can memoize one buildTimeline
// call per data change.
import type { ACPEvent, ACPPermission, ChatMessage, MCPEntrypoint, SessionEvent } from '@/lib/api/types'
import { isPresentedApp } from '@/lib/mcpApps'
import { taskSurfaceFromEvent } from '@/lib/taskSurface'
import { messageText } from '@/lib/messageText'
import { isParentChildACPEvent, sessionEventCoalesceKey } from '@/lib/sessionEvents'
import { isAppToolCall, parseAppToolOutput } from './appTool'
import { isRunningToolStatus, type DisplayToolCall } from './toolPresentation'
import { hasPermissionSurface, normalized } from './TranscriptUtils'

export type TimelineItem =
  | { kind: 'message'; message: ChatMessage; at: number }
  | { kind: 'event'; event: SessionEvent; eventIndex: number; at: number; showHeader: boolean; collapseVoice?: boolean }
  | {
      kind: 'activity'
      entries: ActivityEntry[]
      at: number
      key: string
      header?: ActivityHeader
    }
  // An app the agent saved: a deliverable, shown outside the folded work.
  | { kind: 'app'; call: DisplayToolCall; at: number; key: string }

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

export interface Turn {
  opener?: TimelineItem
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
  messages: ChatMessage[],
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

function appendActivityEntries(activity: ActivityEntry[], entries: ActivityEntry[]): void {
  for (const entry of entries) {
    if (entry.kind !== 'tool') {
      activity.push(entry)
      continue
    }
    const existing = activity.findIndex(
      (candidate) => candidate.kind === 'tool' && candidate.call.id === entry.call.id,
    )
    if (existing >= 0) activity[existing] = entry
    else activity.push(entry)
  }
}

// Activity is part of the canonical timeline: every transcript surface gets the
// same reasoning/tool grouping, and source changes remain explicit boundaries.
function groupActivities(items: TimelineItem[]): TimelineItem[] {
  const out: TimelineItem[] = []
  let activity: Extract<TimelineItem, { kind: 'activity' }> | undefined
  let sourceID = ''
  const flush = () => {
    if (activity) out.push(activity)
    activity = undefined
    sourceID = ''
  }
  for (const item of items) {
    if (!isActivityEvent(item)) {
      flush()
      out.push(item)
      continue
    }
    const nextSourceID = item.event.acp.id
    if (!activity || sourceID !== nextSourceID) {
      flush()
      const entries = eventActivityEntries(item)
      activity = {
        kind: 'activity',
        entries,
        at: item.at,
        key: `activity-${stableEventKey(item.event, item.eventIndex)}`,
        header: item.showHeader
          ? { agent: item.event.acp.agent, title: item.event.acp.title, at: item.event.at }
          : undefined,
      }
      sourceID = nextSourceID
      continue
    }
    appendActivityEntries(activity.entries, eventActivityEntries(item))
    activity.at = item.at
  }
  flush()
  return out
}

// A saved app leaves the activity that produced it and follows it as its own
// item, once per call: a call repeated across activities shows where it was
// last reported. A failed save stays behind as an ordinary tool row.
function liftSavedApps(items: TimelineItem[]): TimelineItem[] {
  const isApp = (entry: ActivityEntry): entry is Extract<ActivityEntry, { kind: 'tool' }> =>
    entry.kind === 'tool' && isAppToolCall(entry.call) &&
    (isRunningToolStatus(entry.call.status) || parseAppToolOutput(entry.call.raw_output) !== null)
  const lastActivity = new Map<string, TimelineItem>()
  for (const item of items) {
    if (item.kind !== 'activity') continue
    for (const entry of item.entries) {
      if (isApp(entry)) lastActivity.set(entry.key, item)
    }
  }
  if (!lastActivity.size) return items
  return items.flatMap((item): TimelineItem[] => {
    if (item.kind !== 'activity') return [item]
    const work = item.entries.filter((entry) => !lastActivity.has(entry.key))
    if (work.length === item.entries.length) return [item]
    return [
      ...(work.length ? [{ ...item, entries: work }] : []),
      ...item.entries.flatMap((entry) =>
        isApp(entry) && lastActivity.get(entry.key) === item
          ? [{ kind: 'app' as const, call: entry.call, at: item.at, key: `app-${entry.key}` }]
          : []),
    ]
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
function opensTurn(item: TimelineItem): boolean {
  if (item.kind === 'message') return item.message.role === 'user'
  if (item.kind !== 'event') return false
  const activity = item.event.bot_activity
  return item.event.voice?.role === 'user' || (activity !== undefined && activity.kind !== 'message_sent')
}

function splitTurns(items: TimelineItem[]): Turn[] {
  const turns: Turn[] = []
  for (const item of items) {
    if (opensTurn(item)) {
      turns.push({ opener: item, items: [] })
      continue
    }
    if (!turns.length) turns.push({ items: [] })
    turns.at(-1)!.items.push(item)
  }
  return turns
}

// True for mechanical work that folds under "Worked for Xs": tools, thinking,
// bare status, resolved permissions, superseded task surfaces. Assistant text is
// classified at turn scope by classifyTurnItems, not here.
export function isCollapsibleWork(
  item: TimelineItem,
  pendingPermissionIds: Set<string>,
  latestTaskSurfaceIndex: Map<string, number>,
): boolean {
  if (item.kind === 'activity') return true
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
  if (event.type === 'acp') {
    return true
  }
  return false
}

// An assistant text block: a streamed acp_message or an acp snapshot carrying
// answer text. Artifacts render their own surface and count as anchors, not text.
function textContent(item: TimelineItem): string | undefined {
  if (item.kind !== 'event' || item.event.type === 'artifact') return undefined
  const phase = item.event.acp?.assistant_phase
  if (phase === 'commentary' || phase === 'partial_answer' || phase === 'final_answer') return undefined
  return item.event.content?.trim() || undefined
}

// An item that reads as produced output rather than process. Result cards are
// pulled from the flow before classification, so artifacts and saved apps are
// the only anchors.
function isOutcomeAnchor(item: TimelineItem): boolean {
  return item.kind === 'app' || (item.kind === 'event' && item.event.type === 'artifact')
}

// Substance markers that separate an answer from a one-line preamble: a heading,
// a list, a table, display math, or more than one paragraph. The bias is toward
// showing — interim narration ("Let me check X first") is a single short
// paragraph and stays folded; anything richer reads as answer and shows.
function hasAnswerStructure(text: string): boolean {
  return (
    /(^|\n)\s{0,3}#{1,6}\s/.test(text) || // heading
    /(^|\n)\s*([-*+]|\d+\.)\s/.test(text) || // bullet or numbered list
    /(^|\n)\s*\|.*\|/.test(text) || // table row
    /\\\[|\$\$/.test(text) || // display math
    text.includes('\n\n') // multiple paragraphs
  )
}

const progressNarrationPattern =
  /\b(?:let me|i(?:'|’)ll|i will|i(?:'|’)m going to|i am going to|i(?:'|’)m (?:checking|running|opening|editing|installing|starting|staging|committing|doing|using|narrowing|tightening|changing))\b/i

function hasAnswerWeight(text: string): boolean {
  return text.length >= 400 || hasAnswerStructure(text)
}

function isLikelyProgressNarration(text: string): boolean {
  if (hasAnswerWeight(text)) return false
  return progressNarrationPattern.test(text)
}

function isSourceNote(text: string): boolean {
  return /^sources?:\s/i.test(text)
}

// Split a completed turn into the work that folds under one "Worked for Xs" and
// the result items shown inline, preserving order. With no final-answer marker
// in stored ACP text, terminal, artifact-linked, source-linked, structured, and
// substantial text stays visible; short unstructured non-terminal text folds as
// process narration. Classifying at turn scope — not per item — is what stops a
// shown message from splitting work into a staircase.
export function classifyTurnItems(
  flow: TimelineItem[],
  pendingPermissionIds: Set<string>,
  latestTaskSurfaceIndex: Map<string, number>,
): { workItems: TimelineItem[]; resultItems: TimelineItem[] } {
  // Pass 1: gather the turn-scope facts each text block needs. A text block
  // brackets an artifact when one sits between it and the adjacent text block.
  const artifactBracketed = new Set<number>()
  const sourceLinkedText = new Set<number>()
  const textIndices: number[] = []
  let lastTextIndex = -1
  let prevTextIndex = -1
  let artifactSincePrevText = false
  let hasAnchor = false
  let hasWork = false
  flow.forEach((item, index) => {
    const text = textContent(item)
    if (text !== undefined) {
      textIndices.push(index)
      if (isSourceNote(text)) {
        sourceLinkedText.add(index)
        if (prevTextIndex >= 0) sourceLinkedText.add(prevTextIndex)
      }
      if (artifactSincePrevText) {
        artifactBracketed.add(index)
        if (prevTextIndex >= 0) artifactBracketed.add(prevTextIndex)
      }
      prevTextIndex = index
      lastTextIndex = index
      artifactSincePrevText = false
    } else if (isOutcomeAnchor(item)) {
      hasAnchor = true
      artifactSincePrevText = true
    } else if (isCollapsibleWork(item, pendingPermissionIds, latestTaskSurfaceIndex)) {
      hasWork = true
    }
  })
  if (lastTextIndex >= 0 && isLikelyProgressNarration(textContent(flow[lastTextIndex]) ?? '')) {
    const previousText = textIndices.at(-2)
    if (previousText !== undefined) sourceLinkedText.add(previousText)
  }
  const showsText = (index: number): boolean =>
    (!hasWork && !hasAnchor) || // a tool-less turn is pure answer
    index === lastTextIndex || // terminal answer
    artifactBracketed.has(index) || // prose introducing/following an artifact
    sourceLinkedText.has(index) || // sources/trailing progress belong with the answer
    hasAnswerWeight(textContent(flow[index]) ?? '')

  // Pass 2: partition in place. Artifacts return false from isCollapsibleWork,
  // so they fall through to results alongside pending questions/task surfaces.
  const workItems: TimelineItem[] = []
  const resultItems: TimelineItem[] = []
  flow.forEach((item, index) => {
    if (textContent(item) !== undefined) {
      ;(showsText(index) ? resultItems : workItems).push(item)
    } else if (isCollapsibleWork(item, pendingPermissionIds, latestTaskSurfaceIndex)) {
      workItems.push(item)
    } else {
      resultItems.push(item)
    }
  })
  return { workItems, resultItems }
}

// Everything between raw history and JSX that doesn't depend on render-only
// state (working, tail). The component memoizes one call per data change so
// parent renders and streaming flags don't rebuild the timeline.
export function buildTimeline(
  messages: ChatMessage[],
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
  const chronological = liftSavedApps(groupActivities(chronologicalItems))
  const turns = splitTurns(chronological)
  for (const turn of turns) {
    const hasWrittenReply = turn.items.some((item) => {
      if (item.kind === 'message') {
        return item.message.role === 'assistant' && Boolean(messageText(item.message).trim())
      }
      return item.kind === 'event' && (item.event.type === 'acp_message' || item.event.type === 'acp') &&
        textContent(item) !== undefined && item.event.acp?.id === (sessionId ?? item.event.session_id)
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
