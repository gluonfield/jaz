import type {
  ACPToolCall,
  ProviderSubagentEvent,
  ProviderSubagentStatus,
  SessionEvent,
  SessionOverviewSubagent,
} from '@/lib/api/types'

export type ProviderSubagentView = SessionOverviewSubagent

export function providerSubagentsFromSources(
  stored: SessionOverviewSubagent[] | undefined,
  events: SessionEvent[],
): ProviderSubagentView[] {
  const byKey = new Map<string, ProviderSubagentView>()
  for (const subagent of stored ?? []) byKey.set(subagent.key, subagent)
  for (const event of events) {
    if (event.type !== 'provider_subagent' || !event.provider_subagent?.id) continue
    const subagent = event.provider_subagent
    const key = providerSubagentKey(event)
    if (!key) continue
    const previous = byKey.get(key)
    const current: ProviderSubagentView = {
      ...subagent,
      key,
      seq: event.seq ?? 0,
      updated_at: event.at,
    }
    byKey.set(key, previous ? mergeProviderSubagentView(previous, current) : current)
  }
  return [...byKey.values()].sort((a, b) => {
    const active = Number(subagentRunning(b)) - Number(subagentRunning(a))
    if (active) return active
    return eventTime(b.updated_at) - eventTime(a.updated_at)
  })
}

function providerSubagentKey(event: SessionEvent): string {
  const subagent = event.provider_subagent
  if (!subagent?.id) return ''
  return event.projection_key || providerKey(subagent)
}

function providerKey(agent: ProviderSubagentEvent, owner = '', id = agent.id) {
  return `provider_subagent:${owner ? owner + ':' : ''}${agent.provider ?? ''}:${id}`
}

// The owner is part of the projection key. Provider IDs can themselves contain colons.
export function activeProviderParents(subagents: ProviderSubagentView[]) {
  const aliases = new Map<string, string>()
  const active = subagents.filter((agent) => agent.status === 'running').map((agent) => {
    const suffix = `:${agent.provider ?? ''}:${agent.id}`
    const owner = agent.key.slice('provider_subagent:'.length, -suffix.length)
    const scoped = agent.key === providerKey(agent, owner)
    if (scoped && agent.thread_id) aliases.set(providerKey(agent, owner, agent.thread_id), agent.key)
    return { agent, owner, scoped }
  })
  for (const { agent } of active) aliases.set(agent.key, agent.key)
  return active.map(({ agent, owner, scoped }) => ({
    agent,
    owner: scoped ? owner : undefined,
    parent: scoped && agent.parent_id ? aliases.get(providerKey(agent, owner, agent.parent_id)) : undefined,
  }))
}

export function looksLikeOpaqueToolID(text: string): boolean {
  return /^(?:toolu_|call_|tool[-_])[A-Za-z0-9_-]+$/.test(text)
}

function isUsefulToolSummary(summary: string): boolean {
  if (!summary || looksLikeOpaqueToolID(summary)) return false
  return summary !== 'Subagent message' && summary !== 'Subagent thinking'
}

function callNeedsTitle(call: ACPToolCall): boolean {
  return !call.title && !call.raw_input
}

export function applyProviderToolTitleFallbacks(events: SessionEvent[]): SessionEvent[] {
  const latestSummaryBySubagent = new Map<string, string>()
  const titleByToolID = new Map<string, string>()

  for (const event of events) {
    if (event.type !== 'provider_subagent') continue
    const summary = event.provider_subagent?.summary?.trim() ?? ''
    const subagentKey = providerSubagentKey(event)
    if (!summary || !subagentKey) continue
    if (looksLikeOpaqueToolID(summary)) {
      const title = latestSummaryBySubagent.get(subagentKey)
      if (title) titleByToolID.set(summary, title)
    } else if (isUsefulToolSummary(summary)) {
      latestSummaryBySubagent.set(subagentKey, summary)
    }
  }

  if (!titleByToolID.size) return events
  return events.map((event) => {
    const calls = event.acp?.tool_calls
    if (!calls?.length) return event
    let changed = false
    const nextCalls = calls.map((call) => {
      const title = call.id ? titleByToolID.get(call.id) : undefined
      if (!title || !callNeedsTitle(call)) return call
      changed = true
      return { ...call, title }
    })
    if (!changed) return event
    return { ...event, acp: event.acp ? { ...event.acp, tool_calls: nextCalls } : event.acp }
  })
}

function mergeProviderSubagentEvent(
  prev: ProviderSubagentEvent | undefined,
  next: ProviderSubagentEvent,
): ProviderSubagentEvent {
  return {
    ...next,
    provider: next.provider || prev?.provider,
    thread_id: next.thread_id || prev?.thread_id,
    parent_id: next.parent_id || prev?.parent_id,
    name: next.name || prev?.name,
    task: next.task || prev?.task,
    role: next.role || prev?.role,
    status: next.status || prev?.status,
    summary: next.summary || prev?.summary,
    prompt: next.prompt || prev?.prompt,
    model: next.model || prev?.model,
    reasoning_effort: next.reasoning_effort || prev?.reasoning_effort,
    started_at_ms: next.started_at_ms ?? prev?.started_at_ms,
    completed_at_ms: next.completed_at_ms ?? prev?.completed_at_ms,
  }
}

function mergeProviderSubagentView(
  previous: ProviderSubagentView,
  current: ProviderSubagentView,
): ProviderSubagentView {
  const currentIsNewer = subagentUpdateIsNewer(previous, current)
  const latest = currentIsNewer ? current : previous
  const earlier = currentIsNewer ? previous : current
  return {
    ...mergeProviderSubagentEvent(earlier, latest),
    key: latest.key,
    seq: Math.max(previous.seq, current.seq),
    updated_at: laterTime(previous.updated_at, current.updated_at),
  }
}

function subagentUpdateIsNewer(previous: ProviderSubagentView, current: ProviderSubagentView): boolean {
  if (previous.seq && current.seq) return current.seq > previous.seq
  return eventTime(current.updated_at) >= eventTime(previous.updated_at)
}

// A subagent with no reported status yet is at work.
export function subagentStatus(subagent: ProviderSubagentView): ProviderSubagentStatus {
  return subagent.status ?? 'running'
}

export function subagentRunning(subagent: ProviderSubagentView): boolean {
  return subagentStatus(subagent) === 'running'
}

function eventTime(value: string): number {
  const time = Date.parse(value)
  return Number.isNaN(time) ? 0 : time
}

function laterTime(a: string, b: string): string {
  return eventTime(b) > eventTime(a) ? b : a
}

export function subagentTitle(subagent: ProviderSubagentView): string {
  const name = subagent.name?.trim()
  const task = subagent.task?.trim()
  if (name && task && name.toLowerCase() === task.toLowerCase()) return humanizeSubagentTask(task)
  const displayName = name && /[_-]/.test(name) ? humanizeSubagentTask(name) : name
  return displayName || (task && humanizeSubagentTask(task)) || subagent.role?.trim() || 'Subagent'
}

export function humanizeSubagentTask(task: string): string {
  const text = task.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text ? text[0].toUpperCase() + text.slice(1) : task
}
