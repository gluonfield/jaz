import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router'
import { createRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ChatLog } from '@/components/bots/ChatLog'
import { botsQuery } from '@/lib/api/bots'
import type { Bot } from '@/lib/api/types'
import { botChat } from '@/lib/bots'
import { observeReactTimings } from '@/lib/reactTimings'
import { until } from './frames'

async function scenario() {
  const root = createRoot(document.body)
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() })
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const at = '2026-10-06T09:00:00Z'
  const bot: Bot = { id: 'a', kind: 'bot', name: 'A', avatar: { shape: 'circle', color: 'blue' }, unread: false, status: 'idle', updated_at: at }
  const peer = { ...bot, name: 'Peer', id: 'b' }
  client.setQueryData(botsQuery.queryKey, [bot, peer])
  const scrollRef = createRef<HTMLDivElement>()
  const render = (update: number, name = 'Peer', text = 'Done') => {
    const bots = [{ ...bot, updated_at: new Date(update).toISOString() }, { ...peer, name }]
    if (update % 2) bots.reverse()
    const { entries } = botChat(
      [{ seq: 1, role: 'user', from_user: true, created_at: at, content: 'Ask [@Peer]', blocks: [] }],
      [{ seq: 2, session_id: bot.id, type: 'room_message', at, room_message: { speaker: 'bot', name: bot.name, text } }],
      bot, [],
    )
    flushSync(() => root.render(
      <QueryClientProvider client={client}>
        <RouterContextProvider router={router}>
          <ChatLog entries={entries} bots={bots} named={false} working={[]} scrollRef={scrollRef}
            paging={{ hasEarlier: false, loading: false, loadEarlier: async () => false }} />
        </RouterContextProvider>
      </QueryClientProvider>,
    ))
  }

  observeReactTimings()
  performance.measure('unrelated')
  render(0)
  const linked = Boolean(document.querySelector('a[href="/bots/b"]'))
  const changes = new PerformanceObserver(() => {})
  changes.observe({ type: 'measure' })
  const bubbleRenders = () => changes.takeRecords().filter((entry) => entry.name.endsWith('ChatBubble')).length
  for (let i = 1; i <= 10; i++) render(i)
  const repeated = bubbleRenders()
  for (let i = 1; i <= 5; i++) render(i, 'Renamed', `**Revision ${i}**`)
  const recorded = bubbleRenders()
  changes.disconnect()
  await until('React timings released', () => performance.getEntriesByType('measure').length <= 1)
  const retained = performance.getEntriesByType('measure').map((entry) => entry.name)
  const plain = document.body.textContent?.includes('[@Peer]')
  const edited = document.querySelector('strong')?.textContent
  return { linked, repeated, recorded, retained, plain, edited }
}

Object.assign(window, { scenario })
