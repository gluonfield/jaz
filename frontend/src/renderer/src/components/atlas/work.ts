import type { SessionView } from '@/components/session/sessionView'
import { mcpInvocation, toolCallCategory } from '@/components/session/toolPresentation'
import { agentLabel } from '@/lib/agentLabel'
import type { AtlasCursor } from '@/lib/api/atlas'
import type { ACPToolCall, Session } from '@/lib/api/types'
import { mcpLabel } from '@/lib/mcpApps'
import { humanizeSubagentTask, subagentRunning, subagentTitle } from '@/lib/providerSubagents'
import { threadRunning } from '@/lib/spawnedThreads'
import { isJazTool } from '@/lib/toolVisibility'

const phases = { thinking: 'Thinking', writing: 'Writing', working: 'Working' }

function toolActivity(call: ACPToolCall) {
  const mcp = mcpInvocation(call)
  const name = mcp?.server_id === 'jaztools' ? mcp.tool : call.tool_name || call.title
  if (isJazTool(name, ['edit_atlas'])) return 'Updating Atlas'
  if (isJazTool(name, ['read_atlas'])) return 'Reading Atlas'
  if (mcp) return mcpLabel(mcp)
  return {
    agent: 'Coordinating agents',
    command: 'Running a command',
    edit: 'Editing files',
    image: 'Viewing an image',
    mcp: 'Using a tool',
    read: 'Reading files',
    search: 'Searching files',
    tool: 'Using a tool',
    web_fetch: 'Reading a page',
    web_search: 'Searching the web',
  }[toolCallCategory(call)]
}

function currentStep(view: SessionView) {
  if (!view.running || view.activity === 'starting') return 'Starting'
  if (view.retrying) return 'Retrying'
  if (view.activeOperation === 'compact') return 'Compacting'
  return view.livePlan ?? (view.activeTool ? toolActivity(view.activeTool) : phases[view.activity])
}

export function atlasWork(session: Session, view: SessionView, working = view.running) {
  const agent = working ? agentLabel(session.runtime_ref?.agent) : undefined
  const helpers = [
    ...view.providerSubagents.filter(subagentRunning).map(subagentTitle),
    ...view.spawnedThreads.filter((t) => !t.archived && threadRunning(t)).map((t) => t.title || t.slug || agentLabel(t.agent)),
  ]
  if (!agent && !helpers.length) return
  return { agent, step: agent && currentStep(view), helpers, subagents: view.providerSubagents }
}

export type AtlasWork = ReturnType<typeof atlasWork>

const noCursors: AtlasCursor[] = []

export function atlasCursors(cursors: AtlasCursor[] | undefined, work: AtlasWork) {
  if (!work || !cursors?.length) return noCursors
  return cursors.flatMap((cursor) => {
    if (cursor.kind === 'thread') return work.agent ? { ...cursor, name: work.agent } : []
    if (cursor.kind !== 'child') return cursor
    const name = humanizeSubagentTask(cursor.name)
    const child = work.subagents.find((a) =>
      a.id === cursor.name || a.name === cursor.name || a.task === cursor.name || subagentTitle(a) === name,
    )
    if (child && !subagentRunning(child)) return []
    return { ...cursor, name: child ? subagentTitle(child) : name }
  })
}
