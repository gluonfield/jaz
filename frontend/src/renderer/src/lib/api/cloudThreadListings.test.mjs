import { afterEach, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { fixture, replace, restoreCloudApiGlobals } from '@/lib/api/cloudTestFixture'

afterEach(restoreCloudApiGlobals)

const prime = { id: 'bot_prime', name: 'Prime', kind: 'bot', main: true }
const bot = { id: 'bot_operations', name: 'Operations', kind: 'bot' }
const chat = {
  id: bot.id,
  title: bot.name,
  source_type: 'bot',
  source_id: bot.id,
  status: 'running',
  updated_at: '2026-12-01T12:00:00Z',
}
const projectChat = { id: 'regular', title: bot.name, space_id: 'project_operations', updated_at: chat.updated_at }
const sideChat = {
  ...projectChat,
  id: 'side-chat',
  source_type: 'bot_worker',
  source_id: bot.id,
  parent_thread_id: bot.id,
}
const swarmWorker = { ...sideChat, id: 'swarm-worker', source_type: 'swarm_worker' }
const archived = { ...projectChat, id: 'archived', archived: true }

test('Cloud working threads use the parent filter and leave swarm activity to its roster', async () => {
  const { api } = fixture({ web: true })
  const child = { ...sideChat, status: 'running', parent_thread_id: projectChat.id }
  replace('fetch', async (request) => {
    const url = new URL(String(request))
    expect(url.pathname).toBe('/v1/threads')
    expect(url.searchParams.get('parent_id')).toBe(projectChat.id)
    expect(url.searchParams.get('include_sourced')).toBe('true')
    return Response.json({ threads: [child, chat, { ...swarmWorker, parent_thread_id: projectChat.id }] })
  })
  const overview = await api.sessionOverviewQuery(projectChat.id, true).queryFn({ signal: new AbortController().signal })
  expect(overview.threads).toMatchObject([{ id: child.id, state: 'running' }])
  expect(overview.threads[0].turn_started_at).toBeUndefined()
})

test('Direct Cloud loads regular and archived pages while sourced chats open from Bots and Swarm', async () => {
  const { api } = fixture({ web: true })
  const worker = { id: sideChat.id, title: 'Review', section: 'working' }
  const swarm = {
    thread_id: bot.id,
    title: bot.name,
    head_seq: 0,
    messages: [],
    members: [{ thread_id: swarmWorker.id, name: 'review', agent: 'codex', state: 'working', last_nudged_seq: 0, last_read_seq: 0 }],
  }
  replace('fetch', async (url) => {
    const { pathname: path, searchParams } = new URL(String(url))
    if (path === '/v1/bots') return Response.json({ bots: [prime, bot] })
    if (path === `/v1/bots/${bot.id}/threads`) return Response.json({ threads: [worker] })
    if (path === '/v1/threads') {
      expect(searchParams.has('include_sourced')).toBe(false)
      if (searchParams.get('archived') === 'false') return Response.json({ threads: [projectChat] })
      expect(searchParams.get('archived')).toBe('true')
      expect(searchParams.get('q')).toBe(bot.name)
      return Response.json({ threads: [archived], next_cursor: 'older' })
    }
    if (path === `/v1/threads/${bot.id}/swarm`) return Response.json(swarm)
    const thread = [chat, sideChat, swarmWorker].find(({ id }) => path === `/v1/threads/${id}`)
    if (thread) return Response.json(thread)
    throw new Error(`Unexpected request: ${url}`)
  })

  const signal = new AbortController().signal
  const listed = await api.sidebarSessionsQuery.queryFn({ signal })
  expect(listed.map((thread) => thread.id)).toEqual([projectChat.id])
  const archive = await api.archivedSessionsQuery(bot.name).queryFn({ signal, pageParam: '' })
  expect(archive.next_cursor).toBe('older')
  expect(archive.sessions).toMatchObject([{ id: archived.id, backend: 'cloud', archived: true }])

  expect(await api.botsQuery.queryFn({ signal })).toEqual([prime, bot])
  expect(await api.getSession(bot.id, signal)).toMatchObject({ id: bot.id, source_type: 'bot' })

  const activity = await api.botThreadsQuery(bot.id).queryFn({ signal })
  const sideChatSession = await api.getSession(activity.threads[0].id, signal)
  expect(sideChatSession).toMatchObject({ id: sideChat.id, source_type: 'bot_worker' })

  const board = await api.swarmQuery(bot.id).queryFn({ signal })
  const swarmSession = await api.getSession(board.members[0].thread_id, signal)
  expect(swarmSession).toMatchObject({ id: swarmWorker.id, source_type: 'swarm_worker' })
})

test('Paired Desktop reads active and archived Cloud chats through its local API', async () => {
  const { api } = fixture()
  const localOrigin = 'http://127.0.0.1:5299'
  api.setApiBaseUrl(localOrigin)
  api.setApiServerMode('local', { pagination: true })
  api.setApiWorkspaceID('cloud-workspace')
  replace('fetch', async (request) => {
    const url = new URL(String(request))
    expect(url.origin).toBe(localOrigin)
    expect(url.pathname).toBe('/v1/threads')
    if (url.searchParams.get('archived') === 'false') return Response.json({ threads: [projectChat] })
    expect(url.searchParams.get('archived')).toBe('true')
    expect(url.searchParams.get('cursor')).toBe('page-two')
    return Response.json({ threads: [archived], next_cursor: 'page-three' })
  })

  const signal = new AbortController().signal
  expect(await api.sidebarSessionsQuery.queryFn({ signal })).toMatchObject([{ id: projectChat.id, backend: 'cloud' }])
  const page = await api.archivedSessionsQuery(bot.name).queryFn({ signal, pageParam: 'page-two' })
  expect(page.next_cursor).toBe('page-three')
  expect(page.sessions).toMatchObject([{ id: archived.id, backend: 'cloud', archived: true }])
})

test('an attached thread reads and steers the same ordered queue', async () => {
  const { api } = fixture()
  api.setApiBaseUrl('http://127.0.0.1:5299')
  api.setApiServerMode('local', { queue_mutations: true })
  const client = new QueryClient()
  const item = { id: 'turn', message: { text: 'Follow up' } }
  const claimed = { queue: [], pending_steers: [item], revision: 'two', allowed_actions: [] }
  replace('fetch', async (request, init) => {
    const url = new URL(String(request))
    expect(url.pathname + url.search).toBe('/v1/threads/thread/queue')
    if (init?.method !== 'POST') return Response.json({ queue: [item], pending_steers: [], revision: 'one', allowed_actions: ['steer'] })
    expect(JSON.parse(init.body)).toEqual({ op: 'steer', id: item.id })
    return Response.json(claimed, { status: 202 })
  })
  try {
    const next = await client.fetchQuery(api.sessionQueueQuery('thread'))
    expect(await api.mutateSessionQueue('thread', { op: 'steer', id: next.queue[0].id })).toEqual(claimed)
  } finally {
    client.clear()
  }
})
