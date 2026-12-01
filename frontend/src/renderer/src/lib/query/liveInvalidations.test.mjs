import { expect, test } from 'bun:test'
import { environmentManager, QueryClient, QueryObserver } from '@tanstack/react-query'
import { activeBotChildrenQuery, botActivityQuery } from '@/lib/api/bots'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { sidebarSessionsQuery } from '@/lib/api/sessions'
import { setLiveInvalidations } from '@/lib/query/liveInvalidations'

test('list observers stop polling after a live snapshot and resume polling when the stream drops', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: Infinity } } })
  const original = { setInterval, clearInterval, isServer: environmentManager.isServer() }
  const active = new Map()
  let sequence = 0
  environmentManager.setIsServer(() => false)
  globalThis.setInterval = (_callback, ms) => {
    active.set(++sequence, ms)
    return sequence
  }
  globalThis.clearInterval = (id) => active.delete(id)
  const queries = [mcpEntrypointsQuery, sidebarSessionsQuery, activeBotChildrenQuery('bot'), botActivityQuery('bot')]
  const results = [[], [], [], { items: [], owed: [], started: {} }]
  const unsubscribe = queries.map((query, i) => new QueryObserver(client, {
    ...query,
    queryFn: async () => results[i],
  }).subscribe(() => {}))
  try {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    const delays = () => [...active.values()].sort((a, b) => a - b)
    await settle()
    expect(delays()).toEqual([3000, 5000, 15000, 15000])
    setLiveInvalidations(client, 'local', true)
    setLiveInvalidations(client, 'bots', true)
    await settle()
    expect(delays()).toEqual([])
    setLiveInvalidations(client, 'local', false)
    await settle()
    expect(delays()).toEqual([5000, 15000])
    setLiveInvalidations(client, 'bots', false)
    await settle()
    expect(delays()).toEqual([3000, 5000, 15000, 15000])
  } finally {
    unsubscribe.forEach((stop) => stop())
    client.clear()
    globalThis.setInterval = original.setInterval
    globalThis.clearInterval = original.clearInterval
    environmentManager.setIsServer(() => original.isServer)
  }
})
