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
