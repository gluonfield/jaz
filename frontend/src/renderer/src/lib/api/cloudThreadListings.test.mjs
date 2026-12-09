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

test.each(['Desktop', 'Web'])('%s Cloud Recents leaves the backing thread in Bots', async (client) => {
  const { api } = fixture({ web: client === 'Web' })
  if (client === 'Desktop') {
    api.setApiBaseUrl('http://127.0.0.1:5299')
    api.setApiServerMode('local', { pagination: true })
    api.setApiWorkspaceID('cloud-workspace')
  }

  const spaceID = 'project_operations'
  const ordinary = { id: 'regular', title: bot.name, space_id: spaceID, updated_at: chat.updated_at }
  const worker = {
    id: 'worker',
    title: 'Review',
    source_type: 'swarm_worker',
    source_id: chat.id,
    parent_thread_id: chat.id,
    updated_at: chat.updated_at,
  }
  replace('fetch', async (url) => {
    switch (new URL(String(url)).pathname) {
      case '/v1/bots':
        return Response.json({ bots: [prime, bot] })
      case '/v1/threads':
        return Response.json({ threads: [primeChat, { ...chat, space_id: spaceID }, worker, ordinary] })
      case `/v1/threads/${chat.id}`:
        return Response.json(chat)
      default:
        throw new Error(`Unexpected request: ${url}`)
    }
  })

  const signal = new AbortController().signal
  const listed = await api.sidebarSessionsQuery.queryFn({ signal })
  expect(listed.map((thread) => thread.id)).toEqual([worker.id, ordinary.id])
  expect(await api.botsQuery.queryFn({ signal })).toEqual([prime, bot])
  expect(await api.getSession(bot.id)).toMatchObject({ id: bot.id, source_type: 'bot' })
})

test('Cloud Web archived threads exclude archived backing chats', async () => {
  const { api } = fixture({ web: true })
  const archived = { id: 'archived', title: bot.name, archived: true, updated_at: chat.updated_at }
  replace('fetch', async (url) => {
    expect(new URL(String(url)).pathname).toBe('/v1/threads')
    return Response.json({ threads: [{ ...chat, archived: true }, archived] })
  })

  const signal = new AbortController().signal
  const page = await api.archivedSessionsQuery(bot.name).queryFn({ signal, pageParam: '' })
  expect(page.sessions.map((thread) => thread.id)).toEqual([archived.id])
})
