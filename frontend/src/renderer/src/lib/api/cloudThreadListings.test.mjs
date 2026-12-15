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
const primeChat = { ...chat, id: prime.id, title: prime.name, source_id: prime.id }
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

test('Direct Cloud hides sourced threads in regular lists and opens them from Bots and Swarm', async () => {
  const { api } = fixture({ web: true })
  const ordinary = [
    projectChat,
    { ...projectChat, id: 'empty-source', source_type: '' },
    { ...projectChat, id: 'blank-source', source_type: ' ' },
  ]
  const sourced = [
    primeChat,
    { ...chat, space_id: projectChat.space_id },
    sideChat,
    swarmWorker,
    { ...projectChat, id: 'setup', source_type: 'cloud_environment_setup' },
    { ...projectChat, id: 'native-context', source_type: 'native_mcp_context' },
    { ...projectChat, id: 'future-internal', source_type: 'future_internal_source' },
  ]
  const inventory = [
    ...sourced,
    ...ordinary,
    archived,
    { ...sideChat, id: 'archived-side-chat', archived: true },
    { ...swarmWorker, id: 'archived-swarm-worker', archived: true },
  ]
  const task = { id: 1, request: 'Review', status: 'in_progress', threads: [{ id: sideChat.id, state: 'working' }] }
  const swarm = {
    thread_id: bot.id,
    title: bot.name,
    head_seq: 0,
    messages: [],
    members: [{ thread_id: swarmWorker.id, name: 'review', agent: 'codex', state: 'working', last_nudged_seq: 0, last_read_seq: 0 }],
  }
  replace('fetch', async (url) => {
    const path = new URL(String(url)).pathname
    if (path === '/v1/bots') return Response.json({ bots: [prime, bot] })
    if (path === `/v1/bots/${bot.id}/activity`) return Response.json({ items: [], owed: [task] })
    if (path === '/v1/threads') return Response.json({ threads: inventory })
    if (path === `/v1/threads/${bot.id}/swarm`) return Response.json(swarm)
    const thread = inventory.find(({ id }) => path === `/v1/threads/${id}`)
    if (thread) return Response.json(thread)
    throw new Error(`Unexpected request: ${url}`)
  })

  const signal = new AbortController().signal
  const listed = await api.sidebarSessionsQuery.queryFn({ signal })
  expect(listed.map((thread) => thread.id)).toEqual(ordinary.map((thread) => thread.id))
  const archive = await api.archivedSessionsQuery(bot.name).queryFn({ signal, pageParam: '' })
  expect(archive.sessions.map((thread) => thread.id)).toEqual([archived.id])

  expect(await api.botsQuery.queryFn({ signal })).toEqual([prime, bot])
  expect(await api.getSession(bot.id, signal)).toMatchObject({ id: bot.id, source_type: 'bot' })

  const activity = await api.botActivityQuery(bot.id).queryFn({ signal })
  const sideChatSession = await api.getSession(activity.owed[0].threads[0].id, signal)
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
  const mirrored = { ...projectChat, slug: 'regular', backend: 'cloud' }
  const archivedMirror = { ...archived, slug: 'archived', backend: 'cloud' }
  replace('fetch', async (request) => {
    const url = new URL(String(request))
    expect(url.origin).toBe(localOrigin)
    expect(url.pathname).toBe('/v1/threads')
    if (!url.search) return Response.json({ threads: [mirrored] })
    expect(url.searchParams.get('archived')).toBe('true')
    expect(url.searchParams.get('cursor')).toBe('page-two')
    return Response.json({ threads: [archivedMirror], next_cursor: 'page-three' })
  })

  const signal = new AbortController().signal
  expect(await api.sidebarSessionsQuery.queryFn({ signal })).toEqual([mirrored])
  const page = await api.archivedSessionsQuery(bot.name).queryFn({ signal, pageParam: 'page-two' })
  expect(page.next_cursor).toBe('page-three')
  expect(page.sessions).toEqual([archivedMirror])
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
