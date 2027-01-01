import { afterEach, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { coalesceSessionEvents, mergeSessionEvent } from '@/lib/sessionEvents'
import { mergeEarlierHistory, mergeHistoryDelta, mergeLatestHistory } from '@/lib/sessionHistory'
import { fixture, replace, restoreCloudApiGlobals } from './cloudTestFixture'

const traceDir = new URL('../../../../../../protocol/testdata/', import.meta.url)

afterEach(restoreCloudApiGlobals)

test('Desktop retries a device opening with the same grant, directory and message', async () => {
  const { api } = fixture()
  api.setApiServerMode('local')
  api.threadCapabilities(true).create_with_initial_message = true
  const input = { backend: 'cloud', executor_target: 'device:mac', device_grant_id: 'repo', device_cwd: '/work' }
  const requests = []
  replace('fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ error: 'Dispatch interrupted' }, { status: 503 })
  })
  const attempt = { current: undefined }
  const submit = () => api.submitNewSession(input, 'Start', {}, () => {}, attempt)
  await expect(submit()).rejects.toThrow('Dispatch interrupted')
  await expect(submit()).rejects.toThrow('Dispatch interrupted')
  expect(requests).toHaveLength(2)
  expect(requests[0]).toMatchObject({ ...input, initial_message: { text: 'Start' } })
  expect(requests[0].idempotency_key).toBeTruthy()
  expect(requests[1]).toEqual(requests[0])
})

test('Cloud mode routes session listing, creation, messages, and turns to /v1/threads endpoints instead of /v1/sessions', async () => {
  const { api } = fixture()
  const paths = []
  replace('fetch', async (url, init) => {
    const parsed = new URL(String(url))
    paths.push(`${init?.method || 'GET'} ${parsed.pathname}${parsed.search}`)
    if (parsed.pathname === '/v1/threads' && (init?.method || 'GET') === 'GET') {
      return Response.json({
        threads: [{
          id: 'thr_1',
          run_id: 'run_1',
          space_id: 'spc_1',
          title: 'Q4 Audit',
          status: 'idle',
          updated_at: '2026-11-22T12:00:00Z',
        }],
      })
    }
    if (parsed.pathname === '/v1/threads' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      return Response.json({
        id: 'thr_2',
        run_id: 'run_2',
        space_id: body.space_id ?? null,
        title: body.title ?? '',
        status: 'idle',
        updated_at: '2026-11-22T12:05:00Z',
      })
    }
    if (parsed.pathname === '/v1/threads/thr_2' && (init?.method || 'GET') === 'GET') {
      return Response.json({
        id: 'thr_2',
        run_id: 'run_2',
        title: 'Cloud Check',
        status: 'idle',
        updated_at: '2026-11-22T12:05:00Z',
      })
    }
    if (parsed.pathname === '/v1/threads/thr_2/messages') {
      return Response.json({
        session: {
          id: 'thr_2',
          slug: 'thr_2',
          run_id: 'run_2',
          title: 'Cloud Check',
          status: 'idle',
          runtime: 'acp',
          backend: 'cloud',
          created_at: '2026-11-22T12:05:00Z',
          updated_at: '2026-11-22T12:05:04Z',
          last_attention_at: '2026-11-22T12:05:04Z',
        },
        messages: [
          { seq: 1, role: 'user', from_user: true, content: 'Hello cloud', blocks: [{ type: 'text', text: 'Hello cloud' }], created_at: '2026-11-22T12:05:01Z' },
          { seq: 3, role: 'assistant', content: 'Hi there', blocks: [{ type: 'text', text: 'Hi there' }], created_at: '2026-11-22T12:05:03Z' },
        ],
        events: [],
        has_earlier: false,
        history_revision: 4,
        latest_event_seq: 4,
        acp_state: 'idle',
      })
    }
    if (parsed.pathname === '/v1/threads/thr_2/turns' && init?.method === 'POST') {
      expect(JSON.parse(init.body)).toMatchObject({ text: 'Follow up', client_request_id: 'retry', mode: 'steer' })
      return Response.json({
        turn: { id: 'trn_1', thread_id: 'thr_2', status: 'queued' },
        replayed: false,
      })
    }
    throw new Error(`Unexpected ${init?.method || 'GET'} ${parsed.pathname}`)
  })

  const created = await api.createSession({ title: 'Cloud Check', model_profile_id: 'openai-prod' })
  expect(created.id).toBe('thr_2')
  expect(created.run_id).toBe('run_2')

  const listed = await api.sidebarSessionsQuery.queryFn({ signal: new AbortController().signal })
  expect(listed.map((s) => s.id)).toEqual(['thr_1'])

  const page = await api.getSessionMessagesPage('thr_2')
  expect(page.messages.map((m) => [m.role, m.content])).toEqual([
    ['user', 'Hello cloud'],
    ['assistant', 'Hi there'],
  ])
  expect(page.latest_event_seq).toBe(4)

  const turn = await api.submitThreadTurn('thr_2', { text: 'Follow up', client_request_id: 'retry' })
  expect(turn.turn.id).toBe('trn_1')
  expect(paths.every((p) => !p.includes('/v1/sessions'))).toBe(true)
})

test('cloudThreadToSession keeps agent identity explicit and openSessionEvents streams canonical format=session events directly', async () => {
  const { api } = fixture()
  const geminiSess = api.cloudThreadToSession({
    id: 'thr_1',
    run_id: 'thr_1',
    title: 'Hi',
    status: 'idle',
    model_profile_id: 'vertex-default',
    model: 'google/gemini-4-hydrogen',
    reasoning_effort: 'high',
    updated_at: '2026-11-24T14:51:22Z',
  })
  expect(geminiSess.runtime_ref?.agent).toBeUndefined()

  const codexSess = api.cloudThreadToSession({
    id: 'thr_2',
    run_id: 'thr_2',
    title: 'Codex',
    runtime_ref: { agent: 'codex' },
    status: 'starting',
    model_profile_id: 'acp:codex',
    model: 'gpt-6.1-sol',
    updated_at: '2026-11-24T14:51:22Z',
  })
  expect(codexSess).toMatchObject({ status: 'running', runtime_ref: { agent: 'codex' } })

  let requestedUrl = ''
  const sseBody = [
    'id: 5\nevent: acp_thought\ndata: {"seq":5,"session_id":"thr_work","type":"acp_thought","projection_key":"acp_thought:thr_work:1","projection_op":"append","acp":{"id":"thr_work","slug":"thr_work","session_id":"thr_work","state":"running","thought":"Checking files."},"at":"2026-11-24T15:00:01Z"}\n\n',
    'id: 6\nevent: acp_tool\ndata: {"seq":6,"session_id":"thr_work","type":"acp_tool","projection_key":"acp_tool:thr_work:c1","projection_op":"replace","acp":{"id":"thr_work","slug":"thr_work","session_id":"thr_work","state":"running","tool_calls":[{"id":"c1","kind":"read","title":"Read app.go","status":"completed","locations":[{"path":"app.go"}]}]},"at":"2026-11-24T15:00:02Z"}\n\n',
  ].join('')
  replace('fetch', async (url) => {
    requestedUrl = String(url)
    return new Response(sseBody, { headers: { 'content-type': 'text/event-stream' } })
  })

  const received = []
  let stop
  await new Promise((resolve) => {
    stop = api.openSessionEvents('thr_work', 4, (ev) => {
      received.push(ev)
      if (received.length === 2) resolve()
    })
  })
  stop()

  expect(requestedUrl).toBe('https://cloud.jaz.example/v1/threads/thr_work/events?format=session&after_seq=4')
  expect(received).toHaveLength(2)
  expect(received[0].type).toBe('acp_thought')
  expect(received[0].acp?.thought).toBe('Checking files.')
  expect(received[1].type).toBe('acp_tool')
  expect(received[1].acp?.tool_calls?.[0]).toMatchObject({
    id: 'c1',
    kind: 'read',
    title: 'Read app.go',
    status: 'completed',
    locations: [{ path: 'app.go' }],
  })
})

test.each(['cloud', 'attached', 'local'])('%s replies keep native questions local', async (mode) => {
  const { api } = fixture({ web: mode === 'cloud' })
  api.setApiServerMode(mode === 'cloud' ? 'cloud' : 'local')
  if (mode === 'attached') api.setApiWorkspaceID('paired')
  const requests = []
  replace('fetch', async (url, init) => {
    requests.push([new URL(url).pathname, JSON.parse(init.body)])
    return Response.json({})
  })
  const form = { request_id: 'question', answers: { regions: { answers: ['South', 'Another region'] } } }
  await api.answerSessionInteractiveResponse('bot', form)
  expect(requests.splice(0)).toEqual([[`/v1/${mode === 'local' ? 'sessions' : 'threads'}/bot/interactive-response`, form]])
  const reply = { request_id: 'question', text: 'yes' }
  if (mode === 'local') {
    await api.answerSessionInteractiveResponse('child', reply)
    expect(requests).toEqual([['/v1/sessions/child/interactive-response', reply]])
    return
  }
  await expect(api.answerSessionInteractiveResponse('child', reply)).rejects.toThrow('text replies')
  await api.answerSessionInteractiveResponse('child', { text: 'continue', plan_requested: true })
  expect(requests).toEqual([['/v1/threads/child/steer', {
    client_request_id: expect.any(String), mode: 'steer', text: 'continue', plan_requested: true,
  }]])
})

test('an obsolete execution choice cannot be dropped when creating a Cloud thread', async () => {
  const { api } = fixture({ web: true })
  api.setApiServerMode('cloud')
  let requests = 0
  replace('fetch', async () => {
    requests++
    return Response.json({})
  })
  await expect(api.createSession({ execution_mode: 'legacy' })).rejects.toThrow('execution choice is unavailable')
  expect(requests).toBe(0)
})

test.each([
  ['local', {}, 'Opening message'],
  ['cloud', {}, undefined],
  ['local', { backend: 'cloud', model_profile_id: 'openai' }, undefined],
  ['cloud', { title: 'Named thread' }, 'Named thread'],
])('opening a %s thread derives provisional titles at submission (%j)', async (mode, input, title) => {
  const { api } = fixture()
  api.setApiServerMode(mode, { create_with_initial_message: true })
  const requests = []
  replace('fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({ error: 'Stop after creation' }, { status: 503 })
  })
  await expect(api.submitNewSession(input, ' Opening message ', {}, () => {})).rejects.toThrow('Stop after creation')
  expect(requests).toHaveLength(1)
  expect(requests[0].title).toBe(title)
})

test.each(['local', 'cloud'])('canonical %s history, queue and opening turn use the same endpoints', async (mode) => {
  const { api } = fixture()
  api.setApiServerMode(mode, {
    pagination: true,
    sse_resume: true,
    create_with_initial_message: true,
    queue_mutations: true,
  })
  const thread = { id: 'th', status: 'idle', created_at: '2026-11-22T12:05:00Z', updated_at: '2026-11-22T12:05:00Z' }
  const session = { ...thread, slug: 'th', runtime: 'acp', backend: mode }
  const requests = []
  let failed = false
  replace('fetch', async (url, init) => {
    const { pathname, search } = new URL(url)
    const body = init?.body ? JSON.parse(init.body) : undefined
    requests.push({ pathname, search, body })
    if (pathname === '/v1/threads') {
      if (!failed) {
        failed = true
        return Response.json({ error: 'Dispatch interrupted' }, { status: 503 })
      }
      return Response.json({ ...(mode === 'cloud' ? thread : session), opening_turn_id: 'opening' })
    }
    if (pathname === '/v1/threads/th/messages') {
      const latest = !new URLSearchParams(search).has('before_seq')
      return Response.json({
        session, messages: [], events: [],
        has_earlier: latest, oldest_seq: latest ? 30 : 1,
        server_head_seq: 48, replay_cursor: latest ? 48 : 29,
        last_seq: latest ? 48 : 29, latest_event_seq: latest ? 48 : 29, history_revision: 3,
        acp_state: 'idle',
      })
    }
    if (pathname === '/v1/threads/th/queue') {
      return Response.json({
        queue: [{ id: 'waiting', message: { text: body?.message.text ?? 'Next' } }],
      })
    }
    throw new Error(`Unexpected request ${pathname}`)
  })
  const attempt = { current: undefined }
  const opened = []
  const submit = () => api.submitNewSession({ title: 'Thread', directory: '/local-only' }, 'Opening message', {}, (prompt) => opened.push(prompt), attempt)
  await expect(submit()).rejects.toThrow('Dispatch interrupted')
  await submit()
  expect(requests[0].body).toEqual(requests[1].body)
  expect(requests[0].body).toMatchObject({ initial_message: { text: 'Opening message' } })
  expect(requests[0].body.idempotency_key).toBeTruthy()
  expect(requests[0].body.directory).toBe(mode === 'local' ? '/local-only' : undefined)
  expect(opened.map((item) => item.sessionId)).toEqual(['th'])

  const latest = await api.getSessionMessagesPage('th')
  const older = await api.getSessionMessagesPage('th', latest)
  expect(requests.slice(2).map((request) => request.search)).toEqual(['?limit=200', '?limit=200&before_seq=30&history_revision=3'])
  expect(older).toMatchObject({ server_head_seq: 48, replay_cursor: 29 })
  const mutation = await api.mutateSessionQueue('th', { op: 'edit', id: 'waiting', message: { text: 'Revised' } })
  expect(mutation).toEqual({
    queue: [{ id: 'waiting', message: { text: 'Revised' } }],
  })
})

function visible(events) {
  return events.flatMap((event) => [event.room_message?.text ?? event.voice?.text ?? event.content ?? event.acp?.thought].filter(Boolean))
}

function structured(events) {
  return events.flatMap(({ seq, acp, room_message: room }) => {
    if (!(acp?.tool_calls || acp?.images || acp?.citations || room)) return []
    return [{
      seq,
      calls: acp?.tool_calls?.map(({ id, status, locations, content }) => ({ id, status, locations, content })),
      images: acp?.images,
      citations: acp?.citations,
      speaker: room?.speaker,
      bot: room?.bot_id,
    }]
  })
}

for (const file of readdirSync(traceDir).filter((name) => name.endsWith('.json'))) {
  const trace = JSON.parse(readFileSync(new URL(file, traceDir), 'utf8'))
  test.each(['local', 'cloud', 'machine'])(`%s replay / ${trace.name}`, async (mode) => {
    const { api } = fixture({ web: mode === 'cloud' })
    const workspace = mode === 'machine' ? 'paired' : null
    if (mode !== 'cloud') {
      api.setApiServerMode('local')
      api.setApiBaseUrl('http://127.0.0.1:5299')
      if (workspace) api.setApiWorkspaceID(workspace)
    }
    const after = trace.resume_after ?? 0
    const start = trace.live.filter((event) => event.seq <= after)
    const pending = trace.live.filter((event) => event.seq > after)
    let live = coalesceSessionEvents(start)
    const prefixes = trace.live.slice(0, start.length).map((_, i) => visible(coalesceSessionEvents(start.slice(0, i + 1))))
    const sessionId = trace.input[0].session_id
    replace('fetch', async (input, init) => {
      expect(init.headers.get('X-Jaz-Cloud-Workspace')).toBe(workspace)
      const url = new URL(String(input))
      expect(url.pathname).toBe(`/v1/threads/${sessionId}/events`)
      expect(url.searchParams.get('after_seq')).toBe(after ? String(after) : null)
      const frames = pending.map((event) => `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      return new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } })
    })
    const received = []
    let stop
    try {
      await new Promise((done) => {
        stop = api.openSessionEvents(sessionId, after, (event) => {
          received.push(event)
          live = mergeSessionEvent(live, event)
          prefixes.push(visible(live))
          if (event.seq === pending.at(-1).seq) done()
        })
      })
    } finally {
      stop?.()
    }
    expect(received).toEqual(pending)
    expect(prefixes).toEqual(trace.prefix)
    const expected = trace.projected ?? trace.pages.at(-1).want.events
    expect(structured(live)).toEqual(structured(expected))
    if (trace.projected) {
      const projected = live.find((event) => event.seq === trace.projected.at(-1).seq)
      expect(projected.acp).toMatchObject(trace.projected.at(-1).acp)
    }

    let history
    for (const step of trace.pages) {
      const page = { ...step.want, messages: [], session: { ...step.want.session, backend: mode === 'local' ? 'local' : 'cloud' } }
      if (step.after !== null) {
        expect(history.replay_cursor).toBe(step.after)
        replace('fetch', async (input) => {
          const url = new URL(String(input))
          expect(url.pathname).toBe(`/v1/threads/${sessionId}/messages`)
          expect(url.searchParams.get('history_view')).toBe(history.history_view)
          expect(url.searchParams.get('history_revision')).toBe(String(history.history_revision))
          expect(url.searchParams.get('after_seq')).toBe(String(step.after))
          return Response.json(page)
        })
        const delta = await api.getThreadHistoryDelta(sessionId, history, new AbortController().signal)
        history = mergeHistoryDelta(history, delta)
      } else if (step.before) {
        history = mergeEarlierHistory(history, page)
      } else {
        history = mergeLatestHistory(history, page)
      }
      expect(history.session.title).toBe(step.want.session.title)
      const cursor = history.replay_cursor
      expect(cursor).toBe(step.before ? page.server_head_seq : page.replay_cursor)
      if (cursor === page.server_head_seq) {
        const projected = coalesceSessionEvents(history.events)
        expect(visible(projected)).toEqual(trace.prefix[step.through - 1])
        if (cursor === trace.live.at(-1).seq) {
          expect(structured(projected)).toEqual(structured(expected))
        } else if (step.after === null && !step.before) {
          expect(structured(projected)).toEqual(structured(step.want.events))
        }
      }
    }
  })
}

test('only events beyond the session stream replay boundary are live, including on reconnect', async () => {
  const { api } = fixture()
  const frame = (seq) => 'data: ' + JSON.stringify({ type: 'acp_tool', session_id: 't', seq }) + '\n\n'
  const streams = [frame(1) + ': live\n\n' + frame(2), frame(3) + ': live\r\n\r\n' + frame(4)]
  replace('fetch', async () => new Response(streams.shift()))
  const seen = []
  let stop
  try {
    await new Promise((resolve) => {
      stop = api.openSessionEvents('t', 0, (event, live) => {
        seen.push([event.seq, live])
        if (event.seq === 4) resolve()
      })
    })
    expect(seen).toEqual([[1, false], [2, true], [3, false], [4, true]])
  } finally {
    stop?.()
  }
})
