import { expect, test } from 'bun:test'
import { atlasCursors, atlasWork } from '@/components/atlas/work'
import { deriveSessionView } from '@/components/session/sessionView'
import { applyAtlasDelta } from '@/lib/api/atlas'
import { atlasTree, metricPoints } from '@/components/atlas/tree'

test('Atlas applies resumed moves, deletions and cursor-only updates without replacing untouched nodes', () => {
  const scope = { topic: 'Jaz', topics: ['Jaz'] }
  const snapshot = applyAtlasDelta(undefined, {
    ...scope,
    seq: 1,
    root: '/thread',
    nodes: [
      { id: 'old', rev: 1, title: 'Design' },
      { id: 'new', rev: 1, title: 'Build' },
      { id: 'a', rev: 1, title: 'Plan', parent: 'old', file: 'plan.md' },
      { id: 'b', rev: 1, title: 'Log', parent: 'new', order: 2 },
    ],
  })
  const next = applyAtlasDelta(snapshot, {
    ...scope,
    seq: 3,
    nodes: [
      { id: 'old', rev: 3, delete: true },
      { id: 'a', rev: 3, title: 'Plan', parent: 'new', file: 'plan.md', order: 1 },
    ],
  })
  const tree = atlasTree(next.nodes, 'Jaz')
  expect(next.root).toBe('/thread')
  expect(next.nodes.get('b')).toBe(snapshot.nodes.get('b'))
  expect(tree.children.get('new').map((node) => node.id)).toEqual(['a', 'b'])
  expect(tree.find('design')).toEqual([])
  expect(tree.find('Jaz BUILD md').map((node) => node.id)).toEqual(['a'])
  const presence = applyAtlasDelta(next, {
    ...scope,
    seq: 3,
    nodes: [],
    cursors: [{ node: 'b', id: 'thread', kind: 'thread', name: 'Writer', x: 0.4, y: 0.7 }],
  })
  expect(presence.nodes).toBe(next.nodes)
  expect(applyAtlasDelta(presence, { ...scope, seq: 3, nodes: [] }).cursors).toEqual([])
})

test('sparklines require a dated series and space readings by elapsed time', () => {
  const first = { date: '2026-01-01', value: 5 }
  const last = { date: '2026-01-05', value: 5 }
  expect(metricPoints([first])).toBeUndefined()
  expect(metricPoints([{ value: 1 }, { value: 2 }])).toBeUndefined()
  expect(metricPoints([last, first])).toBeUndefined()
  expect(metricPoints([first, { date: '2026-01-02', value: 0 }, last]).line).toBe('2,2 14,14 50,2')
  expect(metricPoints([first, last]).line).toBe('2,8 50,8')
})

test('Atlas only enters a real branch or the content of a leaf', () => {
  const nodes = new Map([
    ['root', { id: 'root', title: 'Overview' }],
    ['fact', { id: 'fact', title: 'A fact', parent: 'root', icon: 'folder' }],
    ['visual', { id: 'visual', title: 'Detail', html: '<svg></svg>' }],
    ['image', { id: 'image', title: 'Drawing', image: 'drawing.png' }],
    ['metric', { id: 'metric', title: 'Latency', metric: [{ date: '2026-01-01', value: 5 }] }],
  ])
  const tree = atlasTree(nodes, 'Launch')
  expect(tree.destination('fact')).toBe('root')
  for (const id of ['root', 'visual', 'image', 'metric']) expect(tree.destination(id)).toBe(id)
  nodes.delete('fact')
  expect(atlasTree(nodes, 'Launch').destination('root')).toBe('')
})

test('Atlas follows current tools across a snapshot, concurrent calls, a plan and idle', () => {
  const now = (seq) => new Date(seq * 1000).toISOString()
  const session = { id: 'a', runtime: 'acp', runtime_ref: { agent: 'codex' }, status: 'running' }
  const history = { session, messages: [{ role: 'user', created_at: now(2) }] }
  const tool = (seq, id, kind, status = 'in_progress') => ({
    type: 'acp_tool', at: now(seq), seq, projection_key: 'acp_tool:a:' + id, session_id: 'a',
    acp: { id: 'a', tool_calls: [{ id, kind, status, title: 'Raw command', raw_input: { command: 'Raw input' } }] },
  })
  const read = tool(3, 'read', 'read')
  const work = (events, data = history) => {
    const view = deriveSessionView(data, events)
    return atlasWork(session, view)
  }
  expect(work([], { ...history, acp_last_event_at: now(3), acp_tool_calls: read.acp.tool_calls }).step).toBe('Reading files')
  const edit = { id: 'edit', status: 'running', mcp: { server_id: 'jaztools', tool: 'edit_atlas' } }
  expect(work([], { ...history, acp_last_event_at: now(3), acp_tool_calls: [...read.acp.tool_calls, edit] }).step).toBe('Updating Atlas')
  const events = [tool(1, 'old', 'search'), read, tool(4, 'run', 'execute')]
  expect(work(events).step).toBe('Running a command')
  events.push(tool(5, 'run', 'execute', 'completed'))
  expect(work(events).step).toBe('Reading files')
  events.push(tool(6, 'read', 'read', 'failed'))
  expect(work(events).step).toBe('Working')
  events.push({ type: 'acp_thought', seq: 7, at: now(7), session_id: 'a', acp: { id: 'a', thought: 'Private reasoning' } })
  expect(work(events).step).toBe('Thinking')
  const plan = [{ content: 'Check latency', status: 'in_progress' }]
  events.push({ type: 'acp', seq: 8, at: now(8), session_id: 'a', acp: { id: 'a', plan } })
  expect(work(events).step.activeText).toBe('Check latency')
  expect(work(events, { ...history, acp_active_operation: 'compact' }).step).toBe('Compacting')
  session.status = 'idle'
  expect(work(events)).toBeUndefined()
  expect(atlasWork(session, deriveSessionView(history, events), true).step).toBe('Starting')
})

test('Atlas names live provider agents and child threads and retires each independently', () => {
  const session = { id: 'a', runtime: 'acp', status: 'running' }
  const at = new Date().toISOString()
  const child = { id: 'b', parent_id: 'a', title: 'Reader review', state: 'starting' }
  const agent = { provider: 'codex', id: 'c', name: 'trend_check', status: 'running' }
  const events = [
    { at, session_id: 'a', type: 'provider_subagent', provider_subagent: agent },
    { at, session_id: 'a', type: 'acp', acp: child },
  ]
  const work = () => {
    const view = deriveSessionView({ session, messages: [] }, events)
    return atlasWork(session, view)
  }
  const cursors = [{ kind: 'child', name: 'trend_check' }]
  expect(work().helpers).toEqual(['Trend check', 'Reader review'])
  expect(atlasCursors(cursors, work())[0].name).toBe('Trend check')
  events.push({ ...events[0], provider_subagent: { ...agent, status: 'completed' } })
  expect(work().helpers).toEqual(['Reader review'])
  expect(atlasCursors(cursors, work())).toEqual([])
  expect(atlasCursors([{ kind: 'child', name: 'Trend check' }], work())).toEqual([])
  session.status = 'idle'
  expect(work().agent).toBeUndefined()
  expect(work().helpers).toEqual(['Reader review'])
  events.push({ ...events[1], acp: { ...child, state: 'cancelled' } })
  expect(work()).toBeUndefined()
})
