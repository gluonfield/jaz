import type { SwarmMember } from '@/lib/api/canonicalThreadTypes'
import type { SessionEvent, SessionOverviewThread } from '@/lib/api/types'
import { activeProviderParents, subagentTitle, type ProviderSubagentView } from '@/lib/providerSubagents'
import { isACPStateRunning } from '@/lib/sessionLiveness'

export interface WorkingRun {
  key: string
  title: string
  startedAt?: number
  children: WorkingRun[]
}

export type WorkingRuns = ReturnType<typeof workingRuns>

type Run = Omit<WorkingRun, 'children'> & { parent?: string }

interface Delegations {
  events: SessionEvent[]
  latestUserAt: number
}

function delegatedCalls(sessionId: string, { events, latestUserAt }: Delegations) {
  const calls = new Map<string, Run>()
  for (const { acp, type, at } of events) {
    if (acp?.id !== sessionId) continue
    if (type === 'acp' && acp.state && !isACPStateRunning(acp.state)) {
      calls.clear()
      continue
    }
    for (const call of acp.tool_calls ?? []) {
      if (!call.id || call.mcp) continue
      if (call.status !== 'in_progress') {
        calls.delete(call.id)
        continue
      }
      if (call.tool_name !== 'invoke_subagent' && call.tool_name !== 'subagent') continue
      if (Date.parse(call.started_at || at) < latestUserAt) continue
      const prompt = call.raw_input?.prompt
      const task = typeof prompt === 'string' ? prompt.trim().split('\n', 1)[0] : ''
      const title = call.title && call.title !== call.tool_name ? call.title : task
      calls.set(call.id, {
        key: `call:${call.id}`,
        title: title || 'Subagent',
        startedAt: call.started_at ? Date.parse(call.started_at) : undefined,
      })
    }
  }
  return calls.values()
}

function swarmRuns(sessionId: string, members: SwarmMember[]): Run[] {
  const children = Map.groupBy(members, (member) => member.parent_id)
  const descendants = new Set([sessionId])
  const runs: Run[] = []
  for (const parent of descendants) {
    for (const member of children.get(parent) ?? []) {
      if (descendants.has(member.thread_id)) continue
      descendants.add(member.thread_id)
      if (member.state === 'working') {
        runs.push({ key: `thread:${member.thread_id}`, title: member.name, parent: `thread:${parent}` })
      }
    }
  }
  return runs
}

export function workingRuns({ sessionId, threads, subagents, members, delegations }: {
  sessionId: string
  threads: SessionOverviewThread[]
  subagents: ProviderSubagentView[]
  members?: SwarmMember[]
  delegations?: Delegations
}) {
  const runs: Run[] = []
  for (const thread of threads) {
    if (thread.id === sessionId || thread.archived || !isACPStateRunning(thread.state)) continue
    runs.push({
      key: `thread:${thread.id}`,
      title: thread.title || thread.slug || 'Thread',
      startedAt: thread.turn_started_at ? Date.parse(thread.turn_started_at) : undefined,
    })
  }
  if (members) runs.push(...swarmRuns(sessionId, members))
  for (const { agent, parent, owner } of activeProviderParents(subagents)) {
    runs.push({
      key: agent.key,
      parent: parent ?? (owner ? `thread:${owner}` : undefined),
      title: subagentTitle(agent),
      startedAt: agent.started_at_ms,
    })
  }
  if (delegations) runs.push(...delegatedCalls(sessionId, delegations))
  return runTree(runs)
}

function runTree(runs: Run[]) {
  const unique = new Map(runs.map((run) => [run.key, run]))
  const ordered = [...unique.values()].sort((a, b) => (a.startedAt || Infinity) - (b.startedAt || Infinity))
  const children = Map.groupBy(ordered, (run) => run.parent)
  const roots = ordered.filter((run) => !run.parent || !unique.has(run.parent))
  const count = unique.size
  function branch(run: Run): WorkingRun {
    unique.delete(run.key)
    return { ...run, children: (children.get(run.key) ?? []).map(branch) }
  }
  const tree = roots.map(branch)
  // A cyclic provider chain has no root. Keep its rows visible without claiming a hierarchy.
  for (const run of unique.values()) tree.push({ ...run, children: [] })
  return { roots: tree, count }
}
