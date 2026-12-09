import { afterEach, expect, test } from 'bun:test'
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
const sideChat = { ...projectChat, id: 'side-chat', source_type: 'bot_worker', source_id: bot.id, parent_thread_id: bot.id }
const swarmWorker = { ...sideChat, id: 'swarm-worker', source_type: 'swarm_worker' }
const sourced = [
  { ...chat, space_id: projectChat.space_id },
  sideChat,
  swarmWorker,
  { ...projectChat, id: 'setup', source_type: 'cloud_environment_setup' },
  { ...projectChat, id: 'native-context', source_type: 'native_mcp_context' },
  { ...projectChat, id: 'future-internal', source_type: 'future_internal_source' },
]

test.each(['Desktop', 'Web'])('%s Cloud Recents and Project Chats exclude sourced threads', async (client) => {
  const { api } = fixture({ web: client === 'Web' })
  const ordinary = [
    projectChat,
    { ...projectChat, id: 'empty-source', source_type: '' },
    { ...projectChat, id: 'blank-source', source_type: ' ' },
  ]
  const swarm = {
    thread_id: bot.id,
    title: bot.name,
    head_seq: 0,
    messages: [],
    members: [{ thread_id: swarmWorker.id, name: 'review', agent: 'codex', state: 'working', last_nudged_seq: 0, last_read_seq: 0 }],
  }
  const inventory = [primeChat, ...sourced, ...ordinary, { ...projectChat, id: 'archived', archived: true }]
  replace('fetch', async (url) => {
    const path = new URL(String(url)).pathname
    if (path === '/v1/bots') return Response.json({ bots: [prime, bot] })
    if (path === '/v1/threads') return Response.json({ threads: inventory })
    if (path === `/v1/threads/${bot.id}/swarm`) return Response.json(swarm)
    const thread = inventory.find(({ id }) => path === `/v1/threads/${id}`)
    if (thread) return Response.json(thread)
    throw new Error(`Unexpected request: ${url}`)
  })

  const signal = new AbortController().signal
  const listed = await api.sidebarSessionsQuery.queryFn({ signal })
  expect(listed.map((thread) => thread.id)).toEqual(ordinary.map((thread) => thread.id))
  expect(await api.botsQuery.queryFn({ signal })).toEqual([prime, bot])
  for (const { id, source_type } of [chat, sideChat, swarmWorker]) {
    expect(await api.getSession(id, signal)).toMatchObject({ id, source_type })
  }
  expect((await api.swarmQuery(bot.id).queryFn({ signal })).members).toEqual(swarm.members)
})

test.each(['Desktop', 'Web'])('%s direct Cloud archive excludes sourced threads', async (client) => {
  const { api } = fixture({ web: client === 'Web' })
  const archived = { ...projectChat, id: 'archived', archived: true }
  const archivedSourced = sourced.map((thread) => ({ ...thread, archived: true }))
  replace('fetch', async (url) => {
    expect(new URL(String(url)).pathname).toBe('/v1/threads')
    return Response.json({ threads: [...archivedSourced, projectChat, archived] })
  })

  const signal = new AbortController().signal
  const page = await api.archivedSessionsQuery(bot.name).queryFn({ signal, pageParam: '' })
  expect(page.sessions.map((thread) => thread.id)).toEqual([archived.id])
})
