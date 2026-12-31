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
  const messages = Array.from({ length: 20 }, (_, seq) => ({
    seq: seq + 1, role: 'user' as const, from_user: true, created_at: at, content: seq === 19 ? 'Ask [@Peer]' : `Earlier ${seq}`, blocks: [],
  }))
  const render = (update: number, name = 'Peer', text = 'Done') => {
    const bots = [{ ...bot, updated_at: new Date(update).toISOString() }, { ...peer, name }]
    if (update % 2) bots.reverse()
    const { entries } = botChat(
      messages,
      [{ seq: 21, session_id: bot.id, type: 'room_message', at, room_message: { speaker: 'bot', bot_id: bot.id, name: bot.name, text } }],
      bot, [],
    )
    flushSync(() => root.render(
      <QueryClientProvider client={client}>
        <RouterContextProvider router={router}>
          <ChatLog entries={entries} bots={bots} named working={[]} scrollRef={scrollRef}
            paging={{ through: 21 + update, hasEarlier: false, loading: false, loadEarlier: async () => false }} />
        </RouterContextProvider>
      </QueryClientProvider>,
    ))
  }

  observeReactTimings()
  performance.measure('unrelated')
  render(0)
  const linked = Boolean(document.querySelector('a[href="/bots/b"]'))
  const grouped = !document.querySelector('[aria-busy] > div:first-child > p') && !document.body.textContent?.includes('Earlier 0')
  const changes = new PerformanceObserver(() => {})
  changes.observe({ type: 'measure' })
  const rowRenders = () => changes.takeRecords().filter((entry) => /(?:ChatBubble|BotAvatar)$/.test(entry.name)).length
  for (let i = 1; i <= 10; i++) render(i)
  const repeated = rowRenders()
  for (let i = 1; i <= 5; i++) render(i, 'Renamed', `**Revision ${i}**`)
  const recorded = rowRenders()
  changes.disconnect()
  await until('React timings released', () => performance.getEntriesByType('measure').length <= 1)
  const retained = performance.getEntriesByType('measure').map((entry) => entry.name)
  const plain = document.body.textContent?.includes('[@Peer]')
  const edited = document.querySelector('strong')?.textContent
  return { linked, grouped, repeated, recorded, retained, plain, edited }
}

Object.assign(window, { scenario })
