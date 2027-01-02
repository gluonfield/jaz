import type { SessionEvent, SessionOverviewThread } from '@/lib/api/types'
import { isParentChildACPEvent } from '@/lib/sessionEvents'
import { isACPStateRunning } from '@/lib/sessionLiveness'

export function spawnedThreadsFromSources(
  children: SessionOverviewThread[] | undefined,
  events: SessionEvent[],
): SessionOverviewThread[] {
  const byID = new Map<string, SessionOverviewThread>()
  for (const child of children ?? []) {
    if (child.id) byID.set(child.id, child)
  }
  for (const event of events) {
    const acp = event.acp
    if (event.type !== 'acp' || !acp?.id || !isParentChildACPEvent(event)) continue
    const previous = byID.get(acp.id)
    if (previous && eventTime(previous) > Date.parse(event.at)) continue
    byID.set(acp.id, {
      id: acp.id,
      slug: acp.slug || previous?.slug || '',
      title: acp.title || previous?.title,
      acp_agent: acp.agent || previous?.acp_agent || '',
      state: acp.state,
      model: acp.model || previous?.model,
      reasoning_effort: acp.reasoning_effort || previous?.reasoning_effort,
      archived: previous?.archived,
      turn_started_at: isACPStateRunning(acp.state)
        ? acp.turn_started_at ?? previous?.turn_started_at
        : undefined,
      updated_at: event.at,
    })
  }
  return [...byID.values()].sort((a, b) => {
    const active = Number(isACPStateRunning(b.state)) - Number(isACPStateRunning(a.state))
    return active || eventTime(b) - eventTime(a)
  })
}

function eventTime(thread: SessionOverviewThread) {
  return Date.parse(thread.last_event_at || thread.updated_at) || 0
}
