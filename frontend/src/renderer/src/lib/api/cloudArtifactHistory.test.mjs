import { afterEach, expect, test } from 'bun:test'
import { deriveSessionView } from '@/components/session/sessionView'
import { buildTimeline, classifyTurnItems } from '@/components/session/timeline'
import { botChat } from '@/lib/bots'
import { mergeSessionEvent } from '@/lib/sessionEvents'
import { completeLatestHistory, mergeLatestHistory, reconcileLiveHistory } from '@/lib/sessionHistory'
import { fixture, replace, restoreCloudApiGlobals } from './cloudTestFixture'

afterEach(restoreCloudApiGlobals)

test.each([['Desktop proxy', 1], ['Web', 2]])('%s keeps Cloud cards across SSE and history revision %i', async (surface, revision) => {
  const web = surface === 'Web'
  const { api } = fixture({ web })
  const origin = web ? 'https://cloud.jaz.example' : 'http://127.0.0.1:5299'
  api.setApiBaseUrl(origin)
  api.setApiServerMode(web ? 'cloud' : 'local', { pagination: true })
  api.setApiAuthToken(origin, web ? '' : 'desktop-key')
  if (!web) api.setApiWorkspaceID('cloud-workspace')

  const id = 'thread_artifacts'
  const at = '2026-11-30T10:00:00Z'
  const session = { id, slug: id, status: 'idle', runtime: 'acp', backend: 'cloud', created_at: at, updated_at: at }
  const event = (seq, type) => ({ seq, type, session_id: id, at })
  const artifact = (seq, title, projection_key = 'widget:report') => ({
    ...event(seq, 'artifact'),
    projection_key,
    projection_op: 'replace',
    artifact: { kind: 'artifact', presented: true, artifact: { title, widget_code: '<p>Report</p>' } },
  })
  const original = artifact(4, 'Draft report')
  const archive = artifact(5, 'Archive', 'widget:archive')
  const replacement = artifact(9, 'Final report')
  const app = {
    ...event(10, 'acp_tool'),
    projection_key: `acp_tool:${id}:save`,
    projection_op: 'replace',
    acp: {
      id,
      session_id: id,
      state: 'running',
      tool_calls: [{ id: 'save', tool_name: 'create_artifact', status: 'completed', raw_output: { app_id: 'saved', title: 'Published report', kind: 'artifact' } }],
    },
  }
  const liveEvents = [replacement, app, event(11, 'artifact')]
  let refreshed = false
  const page = (oldest_seq, replay_cursor, events, has_earlier = false) => ({
    session, messages: [], events, history_revision: refreshed ? revision : 1, oldest_seq, replay_cursor, latest_event_seq: replay_cursor, has_earlier,
  })
  const paths = []
  let sendLive
  replace('fetch', async (url, init) => {
    const parsed = new URL(String(url))
    paths.push(parsed.pathname + parsed.search)
    expect(parsed.origin).toBe(origin)
    if (parsed.pathname === `/v1/threads/${id}/messages`) {
      if (parsed.searchParams.get('before_seq') === '21') return Response.json(page(8, 20, liveEvents, true))
      if (parsed.searchParams.get('before_seq') === '8') {
        return Response.json(page(4, 7, [original, artifact(5, 'Reindexed archive', 'widget:archive')]))
      }
      if (refreshed) return Response.json(page(21, 220, [], true))
      return Response.json(page(4, 8, [original, archive]))
    }
    if (parsed.pathname === `/v1/threads/${id}/events`) {
      expect(init.credentials).toBe(web ? 'include' : undefined)
      expect(init.headers.get('Authorization')).toBe(web ? null : 'Bearer desktop-key')
      expect(init.headers.get('X-Jaz-Cloud-Workspace')).toBe(web ? null : 'cloud-workspace')
      const body = new ReadableStream({
        start(controller) {
          sendLive = () => {
            const frames = liveEvents.map((ev) => `id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`).join('')
            controller.enqueue(new TextEncoder().encode(frames))
            controller.close()
          }
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    }
    throw new Error(`Unexpected transcript request ${parsed.pathname}`)
  })

  const cards = (history, live) => {
    const view = deriveSessionView(history, live)
    const timeline = buildTimeline(history.messages, view.displayEvents, id, true)
    const { resultItems } = classifyTurnItems(timeline.chronological, timeline.pendingPermissionIds, new Map())
    const results = resultItems.flatMap((item) => {
      if (item.kind === 'event' && item.event.type === 'artifact') return [item.event.artifact.artifact.title]
      if (item.kind === 'app') return [item.result.app]
      return []
    })
    const chat = botChat(history.messages, view.displayEvents, { id, name: 'Bot' }, [])
    expect(chat.entries.map((entry) => entry.kind === 'artifact' ? entry.event.artifact.artifact.title : entry.result.app)).toEqual(results)
    return results
  }
  const start = await api.getSessionMessagesPage(id)
  expect(cards(start, [])).toEqual(['Draft report', 'Archive'])
  let live = []
  let stop
  try {
    await new Promise((resolve, reject) => {
      stop = api.openSessionEvents(id, start.replay_cursor, (ev) => {
        live = mergeSessionEvent(live, ev)
        if (ev.seq === 11) resolve()
      }, (connected) => {
        if (!connected) {
          reject(new Error('Cloud SSE did not open'))
          return
        }
        sendLive()
      })
    })
  } finally {
    stop?.()
  }
  const expected = ['Final report', { id: 'saved', title: 'Published report', kind: 'artifact' }]
  expect(cards(start, live)).toEqual(['Archive', ...expected])

  refreshed = true
  const latest = await api.getSessionMessagesPage(id)
  expect(cards(latest, reconcileLiveHistory(live, latest))).toEqual(expected)
  const complete = await completeLatestHistory(start, latest, (cursor) => api.getSessionMessagesPage(id, cursor))
  const hydrated = mergeLatestHistory(start, complete)
  const retainedLive = reconcileLiveHistory(live, hydrated)
  expect(retainedLive).toEqual([])
  expect(cards(hydrated, retainedLive)).toEqual([revision === 1 ? 'Archive' : 'Reindexed archive', ...expected])
  expect(paths).toEqual([
    `/v1/threads/${id}/messages?limit=200`,
    `/v1/threads/${id}/events?format=session&after_seq=8`,
    `/v1/threads/${id}/messages?limit=200`,
    `/v1/threads/${id}/messages?limit=200&before_seq=21&history_revision=${revision}`,
    ...(revision === 2 ? [`/v1/threads/${id}/messages?limit=200&before_seq=8&history_revision=2`] : []),
  ])
})
