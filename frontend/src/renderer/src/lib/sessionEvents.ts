import type { ACPEvent, SessionEvent } from '@/lib/api/types'
import { taskSurfaceFromEvent } from '@/lib/taskSurface'

// A child agent's run as seen from its parent. Bare child status belongs in
// Overview > Threads; child task surfaces can still stay inline when actionable.
export function isParentChildACPEvent(event: SessionEvent): boolean {
  return Boolean(
    event.acp?.parent_id &&
      event.acp.parent_id === event.session_id &&
      event.acp.id !== event.session_id,
  )
}

export type SessionEventPlacement = 'transcript' | 'overview' | 'side_chat' | 'internal'

export function isSessionRefreshEventType(type: string): boolean {
  switch (type) {
    case 'session':
    case 'user_message':
    case 'turn_started':
      return true
    default:
      return false
  }
}

export function sessionEventPlacement(event: SessionEvent): SessionEventPlacement {
  if (isSessionRefreshEventType(event.type)) return 'internal'
  switch (event.type) {
    case 'voice_diagnostic':
    case 'queue_updated':
    case 'turn_queued':
      return 'internal'
    case 'acp':
      return isParentChildACPEvent(event) && !taskSurfaceFromEvent(event) ? 'overview' : 'transcript'
    case 'agent_session':
    case 'agent_task':
    case 'provider_subagent':
      return 'overview'
    case 'goal_update':
    case 'goal_clear':
      return 'overview'
    case 'side_chat_message':
      return 'side_chat'
    default:
      return 'transcript'
  }
}

export function sessionEventCoalesceKey(event: SessionEvent): string {
  return event.projection_key ?? ''
}

export function mergeSessionEvent(prev: SessionEvent[], event: SessionEvent): SessionEvent[] {
  const key = sessionEventCoalesceKey(event)
  let keyIndex = -1
  for (let index = 0; index < prev.length; index += 1) {
    const candidate = prev[index]
    if (event.seq && candidate.session_id === event.session_id && candidate.seq === event.seq)
      return prev
    if (key && sessionEventCoalesceKey(candidate) === key) keyIndex = index
  }
  if (keyIndex === -1) return [...prev, event]
  if (event.seq && (prev[keyIndex].seq ?? 0) >= event.seq) return prev
  const next = [...prev]
  next[keyIndex] = mergeProjection(next[keyIndex], event)
  return next
}

export function coalesceSessionEvents(events: SessionEvent[]): SessionEvent[] {
  const ordered = [...events].sort(compareEvents)
  const projected: SessionEvent[] = []
  const seenSeq = new Set<string>()
  const byKey = new Map<string, number>()
  for (const event of ordered) {
    const seqKey = event.seq ? `${event.session_id}:${event.seq}` : ''
    if (seqKey && seenSeq.has(seqKey)) continue
    if (seqKey) seenSeq.add(seqKey)
    const key = sessionEventCoalesceKey(event)
    const index = key ? byKey.get(key) : undefined
    if (index === undefined) {
      if (key) byKey.set(key, projected.length)
      projected.push(event)
    } else {
      projected[index] = mergeProjection(projected[index], event)
    }
  }
  return projected.sort((a, b) => a.session_id === b.session_id && a.seq && b.seq
    ? (a.first_seq ?? a.seq) - (b.first_seq ?? b.seq)
    : compareEvents(a, b))
}

function mergeProjection(prev: SessionEvent, event: SessionEvent): SessionEvent {
  if (event.type === 'acp_message') {
    const first = prev.first_seq ?? event.first_seq ?? (event.projection_op === 'replace' ? prev.seq : undefined)
    if (first) event = { ...event, first_seq: first, at: prev.at }
  }
  if (event.projection_op !== 'append') return event
  return {
    ...prev,
    ...event,
    content:
      event.type === 'acp_message'
        ? `${prev.content ?? ''}${event.content ?? ''}`
        : (event.content ?? prev.content),
    acp: appendACP(prev.acp, event.acp, event.type === 'acp_thought'),
  }
}

function appendACP(previous: ACPEvent | undefined, next: ACPEvent | undefined, thought: boolean): ACPEvent | undefined {
  if (!previous || !next) return next ?? previous
  return {
    ...previous,
    ...next,
    id: next.id || previous.id,
    slug: next.slug || previous.slug,
    agent: next.agent || previous.agent,
    session_id: next.session_id || previous.session_id,
    state: next.state || previous.state,
    modes: next.modes ? { ...previous.modes, ...next.modes } : previous.modes,
    thought: thought ? `${previous.thought ?? ''}${next.thought ?? ''}` : next.thought ?? previous.thought,
    images: appendDistinct(previous.images, next.images),
    citations: appendDistinct(previous.citations, next.citations),
  }
}

function appendDistinct<T extends object>(previous?: T[], next?: T[]): T[] | undefined {
  if (!next?.length) return previous
  const distinct = new Map<string, T>()
  for (const item of [...previous ?? [], ...next]) {
    const key = JSON.stringify(item, Object.keys(item).sort())
    if (!distinct.has(key)) distinct.set(key, item)
  }
  return [...distinct.values()]
}

function compareEvents(a: SessionEvent, b: SessionEvent): number {
  const seqA = a.seq ?? 0
  const seqB = b.seq ?? 0
  if (seqA && seqB && a.session_id === b.session_id) return seqA - seqB
  const timeA = Date.parse(a.at)
  const timeB = Date.parse(b.at)
  return (Number.isNaN(timeA) ? 0 : timeA) - (Number.isNaN(timeB) ? 0 : timeB) || seqA - seqB
}
