import type { SwarmMember } from '@/lib/api/canonicalThreadTypes'
import type { SessionEvent } from '@/lib/api/types'
import { subagentTitle, type ProviderSubagentView } from '@/lib/providerSubagents'
import type { SpawnedThreadView } from '@/lib/spawnedThreads'

export interface WorkingRun {
  key: string
  title: string
  startedAt?: number
  children: WorkingRun[]
}

type Run = Omit<WorkingRun, 'children'> & { parent?: string }

function delegatedCalls(sessionId: string, events: SessionEvent[]) {
  const calls = new Map<string, Run>()
  for (const { acp, type } of events) {
    if (acp?.id !== sessionId) continue
    if (type === 'acp' && ['idle', 'failed', 'cancelled'].includes(acp.state)) calls.clear()
    for (const call of acp.tool_calls ?? []) {
      if (!call.id || call.mcp) continue
      if (call.status !== 'in_progress') {
        calls.delete(call.id)
        continue
      }
      if (call.tool_name !== 'invoke_subagent' && call.tool_name !== 'subagent') continue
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

// Projection keys scope provider-local IDs to the Jaz thread that launched them.
function providerRuns(subagents: ProviderSubagentView[]): Run[] {
  const active = subagents.filter((agent) => agent.status === 'running')
  const aliases = new Map<string, string>()
  for (const agent of active) {
    aliases.set(agent.key, agent.key)
    if (agent.thread_id) aliases.set(agent.key.slice(0, -agent.id.length) + agent.thread_id, agent.key)
  }
  return active.map((agent) => {
    const scope = agent.key.slice(0, -agent.id.length)
    const parent = agent.parent_id && aliases.get(scope + agent.parent_id)
    const owner = scope.slice('provider_subagent:'.length, -`:${agent.provider}:`.length)
    return {
      key: agent.key,
      parent: parent || `thread:${owner}`,
      title: subagentTitle(agent),
      startedAt: agent.started_at_ms,
    }
  })
}

function swarmRuns(sessionId: string, members: SwarmMember[]): Run[] {
  const byId = new Map(members.map((member) => [member.thread_id, member]))
  const runs: Run[] = []
  for (const member of members) {
    if (member.state !== 'working' || member.thread_id === sessionId) continue
    let ancestor = member.parent_id
    for (let depth = 0; ancestor && ancestor !== sessionId && depth < members.length; depth++) {
      ancestor = byId.get(ancestor)?.parent_id
    }
    if (ancestor === sessionId) {
      runs.push({ key: `thread:${member.thread_id}`, title: member.name, parent: `thread:${member.parent_id}` })
    }
  }
  return runs
}

export function workingRuns(
  sessionId: string,
  threads: SpawnedThreadView[],
  subagents: ProviderSubagentView[],
  events: SessionEvent[],
  members: SwarmMember[] = [],
) {
  const runs: Run[] = []
  for (const thread of threads) {
    if (thread.id === sessionId || thread.archived || (thread.state !== 'running' && thread.state !== 'starting')) continue
    runs.push({
      key: `thread:${thread.id}`,
      title: thread.title || thread.slug || 'Thread',
      startedAt: thread.turn_started_at ? Date.parse(thread.turn_started_at) : undefined,
    })
  }
  runs.push(...swarmRuns(sessionId, members), ...providerRuns(subagents), ...delegatedCalls(sessionId, events))
  runs.sort((a, b) => (a.startedAt || Infinity) - (b.startedAt || Infinity))
  const nodes = new Map(runs.map((run) => [run.key, { ...run, children: [] as WorkingRun[] }]))
  const roots: WorkingRun[] = []
  for (const node of nodes.values()) {
    const parent = node.parent && nodes.get(node.parent)
    let ancestor = parent
    for (let depth = 0; ancestor && ancestor !== node && depth < nodes.size; depth++) {
      ancestor = ancestor.parent && nodes.get(ancestor.parent)
    }
    if (parent && !ancestor) parent.children.push(node)
    else roots.push(node)
  }
  return { roots, count: nodes.size }
}
