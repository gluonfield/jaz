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
    if (url.pathname === '/v1/threads') return Response.json({ threads: [mirrored] })
    expect(url.pathname).toBe('/v1/sessions')
    expect(url.searchParams.get('archived')).toBe('true')
    return Response.json({ sessions: [archivedMirror] })
  })

  const signal = new AbortController().signal
  expect(await api.sidebarSessionsQuery.queryFn({ signal })).toEqual([mirrored])
  const page = await api.archivedSessionsQuery(bot.name).queryFn({ signal, pageParam: '' })
  expect(page.sessions).toEqual([archivedMirror])
})

test('an attached machine queue cannot reuse the cached Cloud queue or send a late steer there', async () => {
  const { api } = fixture()
  api.setApiBaseUrl('http://127.0.0.1:5299')
  api.setApiServerMode('local', { queue_mutations: true })
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  const thread = 'test-thread'
  const cloud = { queue: [{ id: 'cloud-prompt', message: { text: 'Cloud work' } }] }
  const machine = { queue: [{ id: 'local-prompt', message: { text: 'Machine work' } }], can_steer: true }
  replace('fetch', async (request, init) => {
    const url = new URL(String(request))
    expect(url.pathname).toBe(`/v1/threads/${thread}/queue`)
    if (init?.method === 'POST') {
      const local = url.searchParams.get('local_only') === '1'
      expect(url.searchParams.get('local_only')).toBe(local ? '1' : '0')
      expect(JSON.parse(init.body)).toEqual({ op: 'steer', id: local ? 'local-prompt' : 'cloud-prompt' })
      return local ? Response.json({ queue: [], can_steer: false }) : new Response(null, { status: 202 })
    }
    return Response.json(url.searchParams.has('local_only') ? machine : cloud)
  })

  try {
    expect(await client.fetchQuery(api.sessionQueueQuery(thread))).toEqual(cloud)
    expect(await client.fetchQuery(api.sessionQueueQuery(thread, true))).toEqual(machine)
    expect(await api.mutateSessionQueue(thread, { op: 'steer', id: 'local-prompt' }, { scope: 'local' })).toEqual({
      kind: 'canonical', queue: { queue: [], can_steer: false },
    })
    expect(await api.mutateSessionQueue(thread, { op: 'steer', id: 'cloud-prompt' }, { scope: 'cloud' })).toEqual({
      kind: 'canonical', queue: undefined,
    })
  } finally {
    client.clear()
  }
})
