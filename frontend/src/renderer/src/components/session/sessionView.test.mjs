import { expect, test } from 'bun:test'
import { deriveSessionView } from '@/components/session/sessionView'
import { findActiveTrigger } from '@/components/session/composerTokens'
import { mergeSessionEvent } from '@/lib/sessionEvents'

test('native commands autocomplete only at the start and retain ordinary arguments', () => {
  expect(findActiveTrigger('/comp', 5)).toEqual({ trigger: '/', start: 0, query: 'comp' })
  expect(findActiveTrigger('/compact preserve context', 25)).toBeNull()
  expect(findActiveTrigger('see /tmp', 8)).toBeNull()
})

test('native controls survive history pagination and clear when the provider withdraws them', () => {
  const state = { config_options: [{ id: 'fast-mode', current_value: 'on' }], commands: [{ name: 'compact' }] }
  const overview = { agent_events: [event(2, 'agent_session', { agent_session: state })] }
  expect(deriveSessionView(data(), [], overview).agentSession).toEqual(state)
  const cleared = { config_options: [], commands: [] }
  expect(deriveSessionView(data(), [event(3, 'agent_session', { agent_session: cleared })], overview).agentSession).toEqual(cleared)
})

const at = (seconds) => new Date(seconds * 1000).toISOString()
const event = (seq, type, fields = {}) => ({
  session_id: 'thread',
  seq,
  type,
  at: at(seq),
  acp: { id: 'thread', agent: 'codex', state: 'running' },
  ...fields,
})
const data = (events = [], userAt = 1) => ({
  session: { id: 'thread', runtime: 'acp', status: 'running', updated_at: at(1) },
  messages: [{ seq: 1, role: 'user', content: 'Prompt', blocks: [], created_at: at(userAt) }],
  events,
})

test('the working label uses only an active step from the current turn', () => {
  const pending = { content: 'Review', status: 'pending' }
  const queued = event(2, 'plan_update', { acp: undefined, plan: { plan: [pending] } })
  expect(deriveSessionView(data([queued]), []).livePlan).toBeUndefined()
  const plan = [pending, { content: 'Verify the layout', status: 'in_progress' }]
  const progress = event(2, 'plan_update', { acp: undefined, plan: { plan } })
  const history = data([progress])
  expect(deriveSessionView(history, []).livePlan?.activeText).toBe('Verify the layout')
  expect(deriveSessionView(data([progress], 3), []).livePlan).toBeUndefined()
  expect(deriveSessionView({ ...history, session: { ...history.session, status: 'idle' } }, []).livePlan).toBeUndefined()
  expect(deriveSessionView({ ...history, acp_assistant: 'Still checking', acp_last_event_at: at(3) }, []).livePlan?.activeText)
    .toBe('Verify the layout')
})

test('a worker list can retire saved questions but cannot discard a live request or an answer', () => {
  const ask = (seq, id) => event(seq, 'permission_request', { permission: { id, status: 'pending', questions: [{ id: 'q', question: 'Choose' }] } })
  const answered = ask(2, 'answered')
  const response = event(3, 'permission_response', { permission: { ...answered.permission, status: 'selected' } })
  const waiting = ask(4, 'waiting')
  const stale = ask(5, 'stale')
  const history = data([answered, response, waiting, stale])
  const incoming = ask(6, 'new')
  const saved = { sessionId: 'thread', ids: ['waiting'] }
  const displayed = deriveSessionView(history, [incoming], undefined, saved)
  expect(displayed.transcriptEvents.filter((e) => e.permission).map((e) => e.seq)).toEqual([2, 3, 4, 6])
  expect(displayed.hasBlockingPendingPermission).toBe(true)
  expect(deriveSessionView(history, [], undefined, saved).hasBlockingPendingPermission).toBe(false)
})

test('saved questions remain open without a live waiter while ended approvals retire', () => {
  const question = event(2, 'permission_request', { permission: { id: 'question', status: 'pending', questions: [{ id: 'choice', question: 'Which option?' }] } })
  const approval = event(3, 'permission_request', { permission: { id: 'approval', status: 'pending', options: [{ id: 'allow', kind: 'allow_once' }] } })
  const ended = event(4, 'acp', { acp: { id: 'thread', state: 'idle', stop_reason: 'end_turn' } })
  const view = deriveSessionView({ ...data([question, approval, ended]), acp_state: 'idle' }, [])
  expect(view.transcriptEvents.filter((event) => event.type === 'permission_response').map((event) => event.permission.id)).toEqual(['approval'])
  const cancelled = event(5, 'permission_response', { permission: { ...question.permission, status: 'cancelled', origin: 'user_stop' } })
  expect(deriveSessionView(data([question, cancelled]), []).transcriptEvents.findLast((event) => event.type === 'permission_response').permission.status).toBe('cancelled')
})

test('voice diagnostics stay out of chat across cached history and live updates', () => {
  const diagnostic = event(2, 'voice_diagnostic', {
    acp: undefined,
    content: JSON.stringify({ id: 'receipt', call_id: 'call', stage: 'append_ack', elapsed_ms: 321 }),
  })
  const spoken = event(3, 'voice_message', {
    acp: undefined,
    voice: { id: 'speech', call_id: 'call', role: 'assistant', text: 'Here are the slides.', at: at(3) },
  })
  const answer = event(4, 'acp_message', { content: '{"slides":3}' })
  for (const count of [0, 1, 3]) {
    const events = [diagnostic, spoken, answer]
    const view = deriveSessionView(data(events.slice(0, count)), events.slice(count))
    expect(view.displayEvents).toEqual([spoken, answer])
  }
})

test('thinking and writing follow the latest own ACP activity across persisted and streamed updates', () => {
  const events = [
    event(2, 'acp_thought', { acp: { id: 'thread', thought: 'Inspect the code' } }),
    event(3, 'acp_tool', { acp: { id: 'thread', tool_calls: [{ id: 'read', status: 'in_progress' }] } }),
    event(4, 'acp_thought', { acp: { id: 'thread', thought: 'Compare the results' } }),
    event(5, 'acp_message', { content: 'Here is the result.' }),
  ]
  const expected = ['working', 'thinking', 'working', 'thinking', 'writing']
  for (let count = 0; count <= events.length; count += 1) {
    const current = events.slice(0, count)
    const activity = expected[count]
    expect(deriveSessionView(data(current), []).activity).toBe(activity)
    expect(deriveSessionView(data(current.slice(0, -1)), current.slice(-1)).activity).toBe(activity)
  }
})

test('thought updates keep their signal after coalescing and ignore metadata and other agents', () => {
  const first = event(2, 'acp_thought', {
    projection_key: 'thought-1',
    projection_op: 'append',
    acp: { id: 'thread', thought: 'Inspect' },
  })
  const tool = event(3, 'acp_tool')
  const next = { ...first, seq: 4, at: at(4), acp: { id: 'thread', thought: ' the result' } }
  const unrelated = [
    event(5, 'acp', { acp: { id: 'thread', state: 'running' } }),
    event(6, 'acp_tool', { acp: { id: 'child', parent_id: 'thread' } }),
    event(7, 'provider_subagent'),
  ]
  expect(deriveSessionView(data([first, tool]), [next, ...unrelated]).activity).toBe('thinking')
})

test('a new user turn or an aggregate snapshot cannot inherit an old thinking signal', () => {
  const old = event(2, 'acp_thought', { acp: { id: 'thread', thought: 'Old reasoning' } })
  expect(deriveSessionView(data([old], 3), []).activity).toBe('working')
  expect(deriveSessionView({ ...data(), acp_thought: 'Unknown order' }, []).activity).toBe('working')
})

test('the composer offers the latest predicted prompt until a turn starts', () => {
  const suggested = event(3, 'acp', { acp: { id: 'thread', agent: 'claude', state: 'idle', suggested_prompt: 'run the test' } })
  expect(deriveSessionView(data([suggested]), []).suggestedPrompt).toBe('run the test')
  expect(deriveSessionView(data(), [suggested]).suggestedPrompt).toBe('run the test')
  // The page's own snapshot of the idle job is newer but says nothing about it.
  const snapshot = { ...data([suggested]), acp_state: 'idle', acp_assistant: 'Done.', acp_last_event_at: at(9) }
  expect(deriveSessionView(snapshot, []).suggestedPrompt).toBe('run the test')
  // A child thread's prediction belongs to the child's composer.
  const child = event(4, 'acp', { acp: { id: 'child', parent_id: 'thread', state: 'idle', suggested_prompt: 'merge it' } })
  expect(deriveSessionView(data([suggested, child]), []).suggestedPrompt).toBe('run the test')
  // A refreshed turn start outranks the older streamed envelope still cached.
  const running = event(5, 'acp', { acp: { id: 'thread', agent: 'claude', state: 'running' } })
  expect(deriveSessionView(data([suggested, running]), [suggested]).suggestedPrompt).toBeUndefined()
})

test('a running turn shows the provider retry until the turn makes progress or ends', () => {
  const retry = event(3, 'acp', { acp: { id: 'thread', agent: 'codex', state: 'running', error: 'Reconnecting... 2/5' } })
  expect(deriveSessionView(data([retry]), []).retrying).toBe('Reconnecting... 2/5')
  expect(deriveSessionView(data(), [retry]).retrying).toBe('Reconnecting... 2/5')
  const midRetry = { ...data(), acp_state: 'running', acp_error: 'Reconnecting... 2/5', acp_last_event_at: at(3) }
  expect(deriveSessionView(midRetry, []).retrying).toBe('Reconnecting... 2/5')
  // Progress clears it, even with the retry envelope still cached from the stream.
  expect(deriveSessionView(data([retry, event(4, 'acp_message', { content: 'Hi' })]), [retry]).retrying).toBeUndefined()
  const failed = event(4, 'acp', { acp: { id: 'thread', agent: 'codex', state: 'failed', error: '429 Too Many Requests' } })
  expect(deriveSessionView(data([retry, failed]), []).retrying).toBeUndefined()
  const child = event(4, 'acp', { acp: { id: 'child', parent_id: 'thread', state: 'running', error: 'Reconnecting... 1/5' } })
  expect(deriveSessionView(data([child]), []).retrying).toBeUndefined()
})

test('a starting agent stays starting until it streams its own first event', () => {
  const starting = { ...data(), acp_state: 'starting' }
  expect(deriveSessionView(starting, []).activity).toBe('starting')
  expect(deriveSessionView(starting, [event(3, 'acp_tool', { acp: { id: 'child', parent_id: 'thread' } })]).activity).toBe('starting')
  expect(deriveSessionView(starting, [event(3, 'acp')]).activity).toBe('working')
  expect(deriveSessionView({ ...data(), acp_state: 'running' }, []).activity).toBe('working')
})

test('clearing goal mode stays off when streamed status replaces an earlier cache entry', () => {
  const updates = [
    event(2, 'acp', {
      projection_key: 'acp_status:thread',
      acp: { id: 'thread', state: 'running', goal_requested: true },
    }),
    event(3, 'goal_update', {
      projection_key: 'goal_update:thread',
      goal: { objective: 'Finish the work', status: 'active' },
      acp: undefined,
    }),
    event(4, 'acp_tool', {
      projection_key: 'acp_tool:thread:read',
      acp: { id: 'thread', state: 'running', goal_requested: true, tool_calls: [{ id: 'read' }] },
    }),
    event(5, 'acp', {
      projection_key: 'acp_status:thread',
      acp: { id: 'thread', state: 'cancelled', goal_requested: false },
    }),
    event(6, 'goal_clear', { projection_key: 'goal_update:thread', acp: undefined }),
  ]
  const active = updates.slice(0, 3).reduce(mergeSessionEvent, [])
  expect(deriveSessionView(data(), active).goalActive).toBe(true)
  expect(deriveSessionView(data(), active).goalRequested).toBe(true)

  const cleared = updates.reduce(mergeSessionEvent, [])
  expect(cleared.map((item) => item.seq)).toEqual([5, 6, 4])
  const view = deriveSessionView(data(), cleared)
  expect(view.goalActive).toBe(false)
  expect(view.goalRequested).toBe(false)

  const normalTurn = mergeSessionEvent(cleared, event(7, 'acp', {
    projection_key: 'acp_status:thread',
    acp: { id: 'thread', state: 'running', goal_requested: false },
  }))
  expect(deriveSessionView(data(), normalTurn).goalRequested).toBe(false)
  const requestedAgain = mergeSessionEvent(normalTurn, event(8, 'acp', {
    projection_key: 'acp_status:thread',
    acp: { id: 'thread', state: 'running', goal_requested: true },
  }))
  expect(deriveSessionView(data(), requestedAgain).goalRequested).toBe(true)
})

test('refreshed goal clear wins over older streamed events before the stream cache is pruned', () => {
  const oldGoal = event(2, 'goal_update', {
    projection_key: 'goal_update:thread',
    goal: { objective: 'Finish the work', status: 'active' },
    acp: undefined,
  })
  const oldRequest = event(3, 'acp', {
    projection_key: 'acp_status:thread',
    acp: { id: 'thread', state: 'running', goal_requested: true },
  })
  const persisted = [
    event(4, 'acp', {
      projection_key: 'acp_status:thread',
      acp: { id: 'thread', state: 'cancelled', goal_requested: false },
    }),
    event(5, 'goal_clear', { projection_key: 'goal_update:thread', acp: undefined }),
  ]
  for (const live of [[oldGoal, oldRequest], []]) {
    const view = deriveSessionView({ ...data(persisted), acp_goal_requested: false }, live)
    expect(view.goal).toBeUndefined()
    expect(view.goalRequested).toBe(false)
  }
})

test('goal clear disarms a running turn without requiring a cancelled status', () => {
  const running = event(2, 'acp', {
    acp: { id: 'thread', state: 'running', goal_requested: true },
  })
  const view = deriveSessionView({ ...data([running]), acp_goal_requested: true }, [
    event(3, 'goal_clear', { acp: undefined }),
  ])
  expect(view.goalRequested).toBe(false)
  expect(view.goalActive).toBe(false)
  expect(view.transcriptEvents.find((item) => item.seq === 2).acp.state).toBe('running')
})

test('working branches stay with the spawning thread across reload, even for reused provider IDs', () => {
  const worker = (id, state = 'running') => ({ id, title: id, state, updated_at: at(2), turn_started_at: at(1) })
  const agent = (owner, id, fields) => ({
    key: `provider_subagent:${owner}:codex:${id}`, id, provider: 'codex', seq: 3,
    name: id, status: 'running', updated_at: at(3), ...fields,
  })
  const overview = {
    threads: [worker('first'), worker('second'), worker('done', 'idle')],
    subagents: [
      agent('first', 'parent', { thread_id: 'native', parent_id: 'native-root', started_at_ms: 2000 }),
      agent('second', 'parent', { thread_id: 'native' }),
      agent('first', 'leaf', { parent_id: 'native' }),
      agent('first', 'unknown', { status: undefined }),
      agent('second', 'finished', { status: 'completed' }),
    ],
  }
  const { roots, count } = deriveSessionView(data(), [], overview).runs
  expect(count).toBe(5)
  expect(roots).toHaveLength(2)
  expect(roots[0]).toMatchObject({ title: 'first', startedAt: 1000 })
  expect(roots[0].children[0]).toMatchObject({ title: 'parent', startedAt: 2000 })
  expect(roots[0].children[0].children.map((run) => run.title)).toEqual(['leaf'])
  expect(roots[1].children[0].children).toEqual([])
  expect(roots[1].children[0].startedAt).toBeUndefined()

  const ended = event(4, 'provider_subagent', {
    projection_key: overview.subagents[0].key,
    provider_subagent: { id: 'parent', status: 'cancelled' },
  })
  const next = deriveSessionView(data(), [ended], overview).runs
  expect(next.count).toBe(4)
  expect(next.roots[0].children.map((run) => run.title)).toEqual(['leaf'])
})

test('a running thread shows only its working swarm descendants, including workers below a waiting member', () => {
  const member = (thread_id, parent_id, state = 'working') => ({ thread_id, parent_id, name: thread_id, state })
  const roster = [
    member('thread', 'coordinator'), member('sibling', 'coordinator'), member('coordinator'),
    member('waiting', 'thread', 'waiting'), member('visible', 'waiting'), member('nested', 'visible'),
    member('outside', 'missing'), member('stopped', 'thread', 'stopped'),
  ]
  const { count, roots } = deriveSessionView(data(), [], undefined, undefined, roster).runs
  expect(count).toBe(2)
  expect(roots.map((run) => run.title)).toEqual(['visible'])
  expect(roots[0].children.map((run) => run.title)).toEqual(['nested'])
})

test('delegations expire at the end of their turn and never count unrelated tools', () => {
  const call = (seq, options = {}) => event(seq, 'acp_tool', {
    acp: { id: 'thread', tool_calls: [{ id: String(seq), tool_name: 'invoke_subagent', status: 'in_progress', ...options }] },
  })
  const history = data([
    call(2),
    event(3, 'acp', { acp: { id: 'thread', state: 'cancelled' } }),
    call(4, { tool_name: 'wait_agent' }),
    call(5, { mcp: { tool: 'subagent' } }),
    call(6, { tool_name: 'subagent', raw_input: { prompt: 'Check the build\nDetails' }, started_at: at(6) }),
  ])
  expect(deriveSessionView(history, []).runs.count).toBe(0)
  history.session.backend = 'cloud'
  const { count, roots } = deriveSessionView(history, []).runs
  expect(count).toBe(1)
  expect(roots[0]).toMatchObject({ title: 'Check the build', startedAt: 6000 })
  expect(deriveSessionView(history, [call(7, { id: '6', status: 'failed' })]).runs.count).toBe(0)
  history.messages.push({ role: 'user', created_at: at(8) })
  expect(deriveSessionView(history, []).runs.count).toBe(0)
})

test('sparse worker updates keep the current clock but never carry it into a later turn', () => {
  const worker = { id: 'child', parent_id: 'thread', state: 'running' }
  const overview = { threads: [{ ...worker, title: 'Worker', updated_at: at(3), turn_started_at: at(2) }] }
  const updates = [
    event(1, 'acp', { acp: { ...worker, state: 'idle' } }),
    event(4, 'acp', { acp: worker }),
  ]
  expect(deriveSessionView(data(), updates, overview).runs.roots[0]).toMatchObject({ title: 'Worker', startedAt: 2000 })
  updates.push(event(5, 'acp', { acp: { ...worker, state: 'idle', turn_started_at: at(2) } }))
  expect(deriveSessionView(data(), updates, overview).runs.count).toBe(0)
  updates.push(event(6, 'acp', { acp: worker }))
  expect(deriveSessionView(data(), updates, overview).runs.roots[0].startedAt).toBeUndefined()
})

test('provider cycles stay finite and opaque projection keys do not invent owners', () => {
  const agent = (id, parent_id) => ({
    key: `provider_subagent:codex:${id}`, id, parent_id, provider: 'codex', name: id, status: 'running',
  })
  const subagents = [
    agent('a:1', 'b:2'), agent('b:2', 'a:1'),
    { ...agent('third', 'a:1'), key: 'other' },
  ]
  const { roots, count } = deriveSessionView(data(), [], { subagents }).runs
  expect(count).toBe(3)
  expect(roots.map((run) => run.title).sort()).toEqual(['a:1', 'b:2', 'third'])
  expect(roots.every((run) => run.children.length === 0)).toBe(true)
})
