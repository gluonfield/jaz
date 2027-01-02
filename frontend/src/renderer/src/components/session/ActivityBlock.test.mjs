import { afterEach, expect, mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import codexAgentCalls from '@/components/session/fixtures/codexAgentCalls.json'
import assistantPhases from '../../../../../../protocol/testdata/assistant-phases.json'
import { coalesceSessionEvents } from '@/lib/sessionEvents'

let inlineDiffs = false
let inlineShellCommands = false

afterEach(() => {
  inlineDiffs = false
  inlineShellCommands = false
})

globalThis.window = {
  jaz: undefined,
  addEventListener: () => {},
  matchMedia: () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }),
}
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
}
globalThis.document = {
  documentElement: {
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    style: { setProperty: () => {}, removeProperty: () => {} },
  },
}

mock.module('@/lib/appearance', () => ({
  useEffectsEnabled: () => false,
  useInlineDiffs: () => inlineDiffs,
  useInlineShellCommands: () => inlineShellCommands,
}))

mock.module('./EditDiffBlock', () => ({
  hasInlineDiff: (call) => (call.content ?? []).some(
    (block) => block.type === 'diff' && block.old_text !== block.new_text,
  ),
  EditDiffBlock: ({ call }) => createElement(
    'span',
    null,
    call.content?.find((block) => block.type === 'diff')?.new_text,
  ),
}))

// A menu's panel is portaled into a document body this renderer does not have.
const popover = await import('@/components/ui/Popover')
mock.module('@/components/ui/Popover', () => ({
  ...popover,
  Popover: ({ trigger }) => trigger,
}))

const { ActivityBlock } = await import('./ActivityBlock')
const { Transcript } = await import('./Transcript')

const renderToStaticMarkup = (element) => renderMarkup(
  createElement(QueryClientProvider, { client: new QueryClient() }, element),
)

const thought = (text, key = 'thought') => ({ kind: 'thought', text, key })
const tool = (call, key = `tool-${call.id}`) => ({ kind: 'tool', call, key })

test('the transcript shows one written answer while spoken wording remains available to find', () => {
  const written = 'Dogtooth, Shadow Robot and Dexory buy parts externally.'
  const spoken = 'Dogtooth, Shadow Robot, and Dexory buy parts externally.'
  const events = [
    { session_id: 'thread', type: 'acp_message', at: new Date(1000).toISOString(), content: written, acp: { id: 'thread', agent: 'codex' } },
    { session_id: 'thread', type: 'voice_message', seq: 2, at: new Date(2000).toISOString(), voice: { id: 'reply', call_id: 'call', role: 'assistant', text: spoken, at: new Date(2000).toISOString() } },
  ]
  for (const groupTurns of [true, false]) {
    for (const working of [true, false]) {
      const props = { messages: [], events, sessionId: 'thread', scrollRef: { current: null }, groupTurns, working }
      const html = renderToStaticMarkup(createElement(Transcript, props))
      expect(html).toContain(written)
      expect(html).not.toContain(spoken)
      expect(html).toContain('Spoken reply')
      expect(renderToStaticMarkup(createElement(Transcript, { ...props, findActive: true }))).toContain(spoken)
      const voiceOnly = renderToStaticMarkup(createElement(Transcript, { ...props, events: events.slice(1) }))
      expect(voiceOnly).toContain(spoken)
      expect(voiceOnly).not.toContain('Spoken reply')
    }
  }
})

test('agent actions keep their outcome and group only for multiple calls', () => {
  const [call] = codexAgentCalls
  for (const [status, label] of [
    ['completed', 'Created an agent'],
    ['failed', 'Failed to create an agent'],
    ['in_progress', 'Creating an agent'],
  ]) {
    for (const count of [1, 3]) {
      const entries = Array.from({ length: count }, (_, index) => tool({ ...call, id: `agent-${index}`, status }))
      const props = { entries, active: true }
      const html = renderToStaticMarkup(createElement(ActivityBlock, props))
      expect(html).toContain(count === 1 ? label : 'Worked with agents')
      expect(html).toContain('aria-expanded="false"')
      expect(html.match(/<button\b/g)).toHaveLength(1)
      expect(html.match(/animate-spin/g) ?? []).toHaveLength(status === 'in_progress' ? 1 : 0)
      if (count === 1) continue
      expect(html).not.toContain(`>${label}<`)
      if (status === 'failed') expect(html).toContain(`${count} failed`)
      const expanded = renderToStaticMarkup(createElement(ActivityBlock, { ...props, findActive: true }))
      expect(expanded).toContain('aria-expanded="true"')
      expect(expanded.split(`>${label}<`)).toHaveLength(count + 1)
      expect(expanded.match(/aria-expanded="false"/g)).toHaveLength(count)
    }
  }
})

test('the production transcript nests agent actions with regular tools in chronological order', () => {
  const [collaboration, activity] = codexAgentCalls
  const props = {
    messages: [],
    events: [{
      session_id: 'thread',
      type: 'acp_tool',
      at: new Date(1000).toISOString(),
      acp: {
        id: 'thread', agent: 'codex', session_id: 'thread', state: 'running',
        tool_calls: [
          { id: 'command', tool_name: 'exec_command' },
          { ...collaboration, id: 'first' },
          { ...activity, id: 'second' },
          { ...collaboration, id: 'resume', title: 'resumeAgent' },
          { ...collaboration, id: 'message', title: 'sendInput' },
          { id: 'read', tool_name: 'read', status: 'in_progress' },
        ],
      },
    }],
    sessionId: 'thread',
    working: true,
  }
  const html = renderToStaticMarkup(createElement(Transcript, props))
  expect(html).toContain('Ran a command, worked with agents, read a file')
  expect(html).not.toContain('Created an agent')
  expect(html.match(/animate-spin/g)).toHaveLength(1)
  const expanded = renderToStaticMarkup(createElement(Transcript, { ...props, findActive: true }))
  expect(expanded.match(/Created an agent/g)).toHaveLength(2)
  const ordered = ['>Command<', 'Created an agent', 'Resumed an agent', 'Messaged an agent', '>Read<']
    .map((value) => expanded.indexOf(value))
  expect(ordered.every((index) => index >= 0)).toBe(true)
  expect(ordered).toEqual([...ordered].sort((a, b) => a - b))
  expect(expanded).not.toContain('Find the current weather')
})

test('expanding transcript activity never nests another agent completion row', () => {
  const [, activity] = codexAgentCalls
  const html = renderToStaticMarkup(createElement(ActivityBlock, {
    entries: [
      tool({ ...activity, raw_input: { ...activity.raw_input, activityKind: 'completed' } }),
      tool({ id: 'empty-completion', tool_name: 'codex.completed', status: 'completed' }),
      tool({ id: 'read', tool_name: 'read', title: 'Read hidden detail', status: 'failed' }),
    ],
    findActive: true,
  }))

  const completions = html.match(/<button\b[^>]*>.*?<\/button>/g)
    .filter((button) => button.includes('Agent finished'))
  expect(completions).toHaveLength(2)
  expect(completions[0]).toContain('aria-expanded="false"')
  expect(completions[1]).toContain('disabled=""')
  expect(completions[1]).not.toContain('aria-expanded')
  expect(html).toContain('Read hidden detail')
  expect(html).toContain('>failed<')
})

test('the live production transcript separates collapsed thoughts from visible commentary and tools', () => {
  const at = (seconds) => new Date(seconds * 1000).toISOString()
  const acp = (id, fields) => ({
    session_id: 'thread',
    type: fields.content ? 'acp_message' : 'acp_thought',
    content: fields.content,
    at: at(fields.at),
    acp: {
      id,
      agent: fields.agent ?? id,
      session_id: id,
      state: 'running',
      title: fields.title,
      thought: fields.thought,
      tool_calls: fields.tool_calls,
    },
  })
  const html = renderToStaticMarkup(createElement(Transcript, {
    messages: [{ seq: 1, role: 'user', content: 'prompt', created_at: at(1) }],
    events: [
      acp('thread', { at: 2, thought: 'reasoning-one' }),
      acp('thread', {
        at: 3,
        tool_calls: [{ id: 'read-1', tool_name: 'read', title: 'Read contract' }],
      }),
      acp('thread', { at: 4, content: 'visible-commentary' }),
      acp('other-agent', {
        at: 5,
        agent: 'review-agent',
        title: 'Independent review',
        thought: 'reasoning-two',
      }),
    ],
    sessionId: 'thread',
    groupTurns: true,
    working: true,
  }))

  const ordered = [
    '>Thought<',
    'Read contract',
    'visible-commentary',
    'review-agent',
    'Independent review',
    '>Thinking<',
  ].map((value) => html.indexOf(value))
  expect(ordered.every((index) => index >= 0)).toBe(true)
  expect(ordered).toEqual([...ordered].sort((a, b) => a - b))
  expect(html).not.toContain('Read a file')
  expect(html).not.toContain('reasoning-one')
  expect(html).not.toContain('reasoning-two')
  expect(html.match(/live-shimmer/g)).toHaveLength(1)
  expect(html).not.toContain('Thought process')
})

test('a running assistant turn keeps message controls hidden until completion', () => {
  const at = (seconds) => new Date(seconds * 1000).toISOString()
  const acp = (fields) => ({
    session_id: 'thread',
    type: fields.content ? 'acp_message' : 'acp_tool',
    content: fields.content,
    at: at(fields.at),
    acp: {
      id: 'thread',
      agent: 'codex',
      session_id: 'thread',
      state: 'running',
      tool_calls: fields.tool_calls,
    },
  })
  const render = (events) => renderToStaticMarkup(createElement(Transcript, {
    messages: [{ seq: 1, role: 'user', content: 'prompt', created_at: at(1) }],
    events,
    sessionId: 'thread',
    groupTurns: true,
    working: true,
  }))
  const copies = (html) => html.match(/aria-label="Message actions"/g)?.length ?? 0

  const interim = acp({ at: 2, content: 'interim-narration' })
  const work = acp({ at: 3, tool_calls: [{ id: 'read', tool_name: 'read', title: 'Read a file' }] })
  const answer = acp({ at: 4, content: 'trailing-answer' })

  expect(copies(render([interim, work]))).toBe(0)
  expect(copies(render([interim, work, answer]))).toBe(0)
})

test('search expansion reveals both reasoning and tool detail', () => {
  const entries = [
    thought('visible-reasoning'),
    tool({ id: 'read', tool_name: 'read', title: 'Read hidden detail' }),
  ]

  const html = renderToStaticMarkup(createElement(ActivityBlock, {
    entries,
    findActive: true,
  }))

  expect(html).toContain('visible-reasoning')
  expect(html).toContain('Read hidden detail')
})

test('mixed snapshots keep prose and the final error action inline and show each work item once', () => {
  const render = (groupTurns, findActive = false) => renderToStaticMarkup(createElement(Transcript, {
    messages: [],
    events: [{
      session_id: 'thread',
      type: 'acp',
      content: 'mixed-answer',
      at: new Date(1000).toISOString(),
      acp: {
        id: 'thread',
        agent: 'generic-acp',
        session_id: 'thread',
        state: 'failed',
        thought: 'mixed-reasoning',
        tool_calls: [{ id: 'read', tool_name: 'read', title: 'Read report' }],
        error: 'Request interrupted',
      },
    }],
    sessionId: 'thread',
    errorAction: { label: 'Retry request', onClick: () => {} },
    groupTurns,
    findActive,
  }))

  const folded = render(true)
  expect(folded).toContain('Worked for')
  expect(folded).toContain('mixed-answer')
  expect(folded).toContain('Retry request')
  expect(folded).not.toContain('>Thought<')
  expect(folded).not.toContain('Read report')
  for (const html of [render(true, true), render(false, true)]) {
    expect(html.match(/mixed-answer/g)).toHaveLength(1)
    expect(html.match(/mixed-reasoning/g)).toHaveLength(1)
    expect(html.match(/Read report/g)).toHaveLength(1)
  }
})

test('the completed production transcript keeps one work fold with searchable activity detail', () => {
  const at = (seconds) => new Date(seconds * 1000).toISOString()
  const html = renderToStaticMarkup(createElement(Transcript, {
    messages: [{ seq: 1, role: 'user', content: 'prompt', created_at: at(1) }],
    events: [
      {
        session_id: 'thread',
        type: 'acp_thought',
        at: at(2),
        acp: {
          id: 'thread', agent: 'codex', session_id: 'thread', state: 'running',
          thought: 'completed-reasoning',
        },
      },
      {
        session_id: 'thread',
        type: 'acp_tool',
        at: at(3),
        acp: {
          id: 'thread', agent: 'codex', session_id: 'thread', state: 'running',
          tool_calls: [{ id: 'read', tool_name: 'read', title: 'Read finished file' }],
        },
      },
      {
        session_id: 'thread',
        type: 'acp_message',
        content: 'completed-answer',
        at: at(4),
        acp: { id: 'thread', agent: 'codex', session_id: 'thread', state: 'completed' },
      },
    ],
    sessionId: 'thread',
    groupTurns: true,
    findActive: true,
  }))

  expect(html.match(/Worked for/g)).toHaveLength(1)
  expect([...html.matchAll(/<time [^>]*dateTime="([^"]+)"/g)].map((match) => match[1])).toEqual([at(1), at(4)])
  const ordered = ['completed-reasoning', 'Read finished file', 'completed-answer']
    .map((value) => html.indexOf(value))
  expect(ordered.every((index) => index >= 0)).toBe(true)
  expect(ordered).toEqual([...ordered].sort((a, b) => a - b))
})

test('a folded turn counts the command that finished last, wherever its row stands', () => {
  const at = (seconds) => new Date(seconds * 1000).toISOString()
  const acp = { id: 'thread', agent: 'codex', session_id: 'thread', state: 'running' }
  const run = (id, started, ended) => ({ session_id: 'thread', type: 'acp_tool', at: at(ended), acp: { ...acp, tool_calls: [{ id, title: id, status: 'completed', started_at: at(started) }] } })
  const say = (content, second) => ({ session_id: 'thread', type: 'acp_message', content, at: at(second), acp })
  const html = renderToStaticMarkup(createElement(Transcript, {
    messages: [{ seq: 1, role: 'user', content: 'Build it', created_at: at(1) }],
    events: [run('lint', 3, 4), say('Building', 5), run('test', 6, 7), run('build', 2, 62), say('Built', 63)],
    sessionId: 'thread',
    groupTurns: true,
  }))
  expect(html).toContain('Worked for 1m 1s')
})

test('a map the agent shows stays with the answer, outside the work fold, with a Maps menu on each place and its link where it has one', () => {
  const at = (seconds) => new Date(seconds * 1000).toISOString()
  const acp = (state, extra) => ({ id: 'thread', agent: 'claude', session_id: 'thread', state, ...extra })
  const html = renderToStaticMarkup(createElement(Transcript, {
    messages: [{ seq: 1, role: 'user', content: 'Coffee near Kings Cross?', created_at: at(1) }],
    events: [
      { session_id: 'thread', type: 'acp_tool', at: at(2), acp: acp('running', { tool_calls: [{ id: 'map', tool_name: 'mcp__jaztools__show_map', title: 'Locating cafés' }] }) },
      {
        session_id: 'thread',
        type: 'artifact',
        at: at(3),
        artifact: {
          kind: 'map',
          presented: true,
          map: { title: 'Coffee near Kings Cross', places: [
            { name: 'Caravan', latitude: 51.5357, longitude: -0.1253, address: '1 Granary Square, London', url: 'https://caravanrestaurants.co.uk/kings-cross' },
            { name: 'Granary Square', latitude: 51.5355, longitude: -0.1258 },
          ] },
        },
      },
      { session_id: 'thread', type: 'acp_message', content: 'Caravan is the pick.', at: at(4), acp: acp('completed') },
    ],
    sessionId: 'thread',
    groupTurns: true,
  }))

  expect(html.match(/Worked for/g)).toHaveLength(1)
  expect(html).not.toContain('Locating cafés')
  expect(html).toContain('Coffee near Kings Cross</span>')
  expect(html.match(/aria-haspopup="menu"[^>]*>Maps</g)).toHaveLength(2)
  expect(html.match(/>Website</g)).toHaveLength(1)
  expect(html).toContain('href="https://caravanrestaurants.co.uk/kings-cross" target="_blank" rel="noreferrer" aria-label="Caravan website"')
  expect(html.indexOf('Worked for')).toBeLessThan(html.indexOf('Caravan'))
})

test('inline shell preference keeps commands and output on the transcript axis', () => {
  const entries = [
    thought('reasoning-before-command'),
    tool({
      id: 'command-1',
      kind: 'execute',
      title: 'bun test',
      raw_input: { cmd: 'bun test' },
      content: [{ type: 'text', text: 'unique-shell-output' }],
    }),
  ]

  inlineShellCommands = false
  const folded = renderToStaticMarkup(createElement(ActivityBlock, {
    entries,
    findActive: true,
  }))
  expect(folded).not.toContain('unique-shell-output')

  inlineShellCommands = true
  const inline = renderToStaticMarkup(createElement(ActivityBlock, {
    entries,
    findActive: true,
  }))
  expect(inline).toContain('reasoning-before-command')
  expect(inline).toContain('unique-shell-output')
})

test('inline diff preference keeps file changes on the transcript axis', () => {
  const entries = [tool({
    id: 'edit-1',
    kind: 'edit',
    title: 'Edit example.go',
    content: [{
      type: 'diff',
      path: 'example.go',
      old_text: 'before_unique_line',
      new_text: 'after_unique_line',
    }],
  })]

  inlineDiffs = false
  const folded = renderToStaticMarkup(createElement(ActivityBlock, {
    entries,
    findActive: true,
  }))
  expect(folded).not.toContain('after_unique_line')

  inlineDiffs = true
  const inline = renderToStaticMarkup(createElement(ActivityBlock, { entries }))
  expect(inline).toContain('after_unique_line')
})

const { QuestionPermissionCard } = await import('./QuestionPermissionCard')

const event = {
  session_id: 'thread', type: 'permission_request',
  permission: { id: 'questions', status: 'pending', questions: [
    { id: 'scope', question: 'Which workloads?', multi_select: true, is_other: true, options: [
      { label: '1', description: 'SQL warehouses' }, { label: 'Spark' }, { label: 'ML' },
    ] },
    { id: 'goal', question: 'What is the goal?', is_other: true },
    { id: 'secret', question: 'Private answer?', is_secret: true, is_other: true },
  ] },
}

function render(resolution) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(QuestionPermissionCard, { event, resolution }),
  ))
}

test('a pending question shows the description alongside a numeric option', () => {
  expect(render()).toContain('1 — SQL warehouses')
})

test('a fresh mount renders saved choices and custom answers as visible read-only history', () => {
  const html = render({ ...event.permission, status: 'selected', answers: { scope: ['1', 'Spark', 'Custom scripts'], goal: [], secret: ['private-value'] } })
  expect(html).toContain('Which workloads?')
  expect(html).toContain('1 — SQL warehouses')
  expect(html).toContain('Spark')
  expect(html).toContain('Custom scripts')
  expect(html).not.toContain('ML')
  expect(html).toContain('What is the goal?')
  expect(html).toContain('Skipped')
  expect(html).toContain('••••••••')
  expect(html).not.toContain('private-value')
  expect(html).not.toContain('<input')
  expect(html).not.toContain('<button')
  expect(html).not.toContain('Asked 3 questions')
})

test('cancelled and older answered events remain distinguishable from skipped answers', () => {
  expect(render({ ...event.permission, status: 'cancelled' })).toContain('Cancelled')
  const old = render({ ...event.permission, status: 'selected', selected_option_id: 'answered' })
  expect(old).toContain('Answered')
  expect(old).not.toContain('Skipped')
  expect(old).not.toContain('<input')
})

test('commentary and answers stay inline after reconnect and completion', () => {
  const props = { messages: [], sessionId: assistantPhases.name, scrollRef: { current: null }, groupTurns: true }
  const [initial, reconnect] = [assistantPhases.live.slice(0, 1), assistantPhases.pages[1].want.events]
  const live = renderToStaticMarkup(createElement(Transcript, {
    ...props, events: coalesceSessionEvents([...initial, ...reconnect.slice(0, 4)]), working: true,
  }))
  expect(live).toContain('I will check the source.')
  expect(live).toContain('One result.')
  expect(live).not.toContain('I will check.')
  expect(live).not.toContain('Worked for')

  for (const events of [
    assistantPhases.pages.at(-1).want.events,
    [...initial, ...reconnect],
    [...initial, ...reconnect.filter((event) => event.acp?.assistant_phase !== 'final_answer')],
  ]) {
    const completed = renderToStaticMarkup(createElement(Transcript, { ...props, events: coalesceSessionEvents(events) }))
    expect(completed).toContain('Worked for')
    expect(completed.split('I will check the source.')).toHaveLength(2)
    expect(completed.indexOf('I will check the source.')).toBeLessThan(completed.indexOf('One result.'))
    expect(completed.split('One result.')).toHaveLength(2)
    if (events.some((event) => event.acp?.assistant_phase === 'final_answer')) {
      expect(completed.split('Finished.')).toHaveLength(2)
    }
  }
})

test('a steer leaves commentary above the follow-up and folds only the preceding work', () => {
  const at = (seq) => new Date(seq * 1000).toISOString()
  const user = (seq, content) => ({ seq, role: 'user', content, created_at: at(seq) })
  const acp = { id: 'thread', agent: 'codex', session_id: 'thread', state: 'running' }
  const progress = {
    type: 'acp_message', session_id: 'thread', seq: 2, at: at(2),
    content: 'Checking audio output.', acp: { ...acp, assistant_phase: 'commentary' },
  }
  const work = [
    { type: 'acp_thought', session_id: 'thread', seq: 3, at: at(3), acp: { ...acp, thought: 'Inspect settings' } },
    { type: 'acp_tool', session_id: 'thread', seq: 4, at: at(4), acp: { ...acp, tool_calls: [
      { id: 'js', title: 'jaztools: browser_js', raw_input: { server: 'jaztools', tool: 'browser_js', arguments: {} } },
    ] } },
  ]
  const render = (events, working, findActive = false) => renderToStaticMarkup(createElement(Transcript, {
    messages: [user(1, 'No sound'), user(5, 'Music is playing')], events, sessionId: 'thread', groupTurns: true, working, findActive,
  }))
  for (const working of [true, false]) {
    const prose = render([progress], working)
    expect(prose).not.toContain('Worked for')
    expect(prose).toContain(progress.content)
    const folded = render([progress, ...work], working)
    expect(folded.match(/Worked for/g)).toHaveLength(1)
    expect(folded).not.toContain('Browser js')
    expect(folded).not.toContain('>Thought<')
    expect(folded).toContain(progress.content)
    expect(folded.indexOf(progress.content)).toBeLessThan(folded.indexOf('Music is playing'))
    const expanded = render([progress, ...work], working, true)
    expect(expanded).toContain('Browser js')
    expect(expanded).toContain('Inspect settings')
    expect(expanded.split(progress.content)).toHaveLength(2)
  }
})

test('plugin calls own their label and color icon while adjacent shell calls keep terminal presentation', () => {
  const mcp = { server_id: 'wolfram', tool: 'get_context', plugin_name: 'Wolfram', title: 'Wolfram Context', icon: 'https://images.example/wolfram.png' }
  const call = { id: 'one', kind: 'execute', mcp, title: 'jaz_mcp: mcp_wolfram_main_get_context', raw_input: { arguments: {} } }
  const command = { id: 'shell', kind: 'execute', raw_input: { command: 'git status' } }
  const render = (calls) => renderToStaticMarkup(createElement(ActivityBlock, { entries: calls.map((call) => tool(call)) }))
  for (const inline of [true, false]) {
    inlineShellCommands = inline
    const html = render([call, command])
    expect(html).toContain('Wolfram Context')
    expect(html).toContain('src="https://images.example/wolfram.png"')
    expect(html).not.toContain('jaz_mcp')
    expect(html).not.toContain('Ran a command')
    expect(html).toContain('git status')
    expect(html.match(/<button\b/g)).toHaveLength(inline ? 1 : 2)
  }
  expect(render([call, { ...call, id: 'two' }])).toContain('Wolfram · 2 calls')
  expect(render([call, { ...call, id: 'other', mcp: { server_id: 'notes', tool: 'get_notes' } }])).toContain('Get notes')
})

test('MCP calls fold on completion while the correlated widget stays inline before the answer', () => {
  const mcp = { server_id: 'plugin:wolfram:main', tool: 'solve', title: 'Solve', invocation_id: 'math', plugin_name: 'Wolfram', icon: 'https://images.example/wolfram.png' }
  const activity = {
    type: 'acp_tool', session_id: 'thread', seq: 1, at: new Date(1000).toISOString(),
    acp: { id: 'thread', agent: 'codex', session_id: 'thread', state: 'completed', tool_calls: [
      { id: 'context', kind: 'execute', mcp: { ...mcp, invocation_id: 'ctx', title: 'Context', tool: 'context' } },
      { id: 'math', kind: 'execute', mcp, title: 'raw proxy tool' },
    ] },
  }
  const answer = { type: 'acp_message', session_id: 'thread', seq: 2, at: new Date(2000).toISOString(), content: 'Final answer' }
  const widget = {
    type: 'mcp_app', session_id: 'thread', seq: 3, at: new Date(3000).toISOString(),
    mcp_app: { mcp, server_id: mcp.server_id, tool: mcp.tool, result: { content: [] }, presented: true },
  }
  for (const working of [false, true]) {
    const html = renderToStaticMarkup(createElement(Transcript, {
      messages: [], events: [activity, answer, widget], sessionId: 'thread', groupTurns: true, working,
    }))
    expect(html).not.toContain('raw proxy tool')
    expect(html.includes('Worked for')).toBe(!working)
    expect(html.includes('Wolfram Context')).toBe(working)
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1)
    expect(html.match(/>Wolfram Solve</g)).toHaveLength(1)
    expect(html.indexOf('Wolfram Solve')).toBeLessThan(html.indexOf('Final answer'))
  }
})
