import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { BotDetails } from '@/components/bots/BotDetails'
import { botThreadsQuery } from '@/lib/api/bots'
import type { Bot } from '@/lib/api/types'
import { frame, until } from './frames'

const updated_at = new Date().toISOString()
const bot: Bot = { id: 'a', name: 'Atlas', kind: 'bot', avatar: { shape: 'circle', color: 'blue' }, unread: false, status: 'idle', updated_at }
const waiting = { id: 'approval', title: 'Approve report', section: 'waiting', updated_at }
const history = Array.from({ length: 101 }, (_, index) => ({
  id: String(index + 1), title: `Report ${index + 1}`, section: index === 100 ? 'stopped' : 'resolved', updated_at,
}))
const limits: number[] = []
const pending = Promise.withResolvers<void>()
window.fetch = async (input) => {
  const url = new URL(String(input))
  if (url.pathname !== '/v1/bots/a/threads') return new Response(null, { status: 404 })
  const limit = Number(url.searchParams.get('limit'))
  limits.push(limit)
  if (limit === 100) await pending.promise
  return Response.json({ threads: [waiting, ...history.slice(0, limit)], more: limit < history.length })
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
let opened = ''
createRoot(document.body).render(
  <QueryClientProvider client={client}>
    <div className="h-screen w-[520px] bg-bg">
      <BotDetails bot={bot} focusName={false} working={false} onAdd={(tab) => { opened = tab.id }} />
    </div>
  </QueryClientProvider>,
)

async function scenario() {
  const toggle = await until('resolved', () => document.querySelector<HTMLButtonElement>('section[aria-label="Resolved"] > button'))
  const panel = document.querySelector<HTMLElement>('[role=tabpanel]')!
  async function settle() {
    await frame()
    await Promise.all(panel.getAnimations({ subtree: true }).map((animation) => animation.finished))
    await frame()
  }
  function reachable(id: string) {
    const row = panel.querySelector<HTMLButtonElement>(`[data-worker="${id}"]`)
    if (!row) return
    const box = row.getBoundingClientRect()
    if (row.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) return row
  }

  const idle = panel.innerText
  const key = botThreadsQuery(bot.id).queryKey
  const page = client.getQueryData(key)!
  const task = { id: 'work', title: 'Prepare summary', section: 'working' as const, updated_at }
  client.setQueryData(key, { ...page, threads: [task, ...page.threads] })
  await until('first worker', () => reachable('work')?.closest('[aria-label="Working"]'))
  client.setQueryData(key, page)
  await until('last worker gone', () => !panel.querySelector('[aria-label="Working"]'))

  toggle.click()
  await settle()
  const beforeScroll = [...limits]
  const bottom = () => panel.scrollTo(0, panel.scrollHeight)
  bottom()
  await until('next page', () => limits.includes(100))
  panel.scrollTo(0, 0)
  await settle()
  bottom()
  await settle()
  pending.resolve()
  await until('second page', () => panel.querySelector('[data-worker="100"]'))
  await settle()
  const beforeSecondScroll = [...limits]
  bottom()
  await until('last page', () => panel.querySelector('[data-worker="101"]'))
  await settle()
  bottom()
  const oldest = await until('oldest thread', () => reachable('101'))
  await settle()
  oldest.click()
  return { idle, beforeScroll, beforeSecondScroll, limits, opened }
}

Object.assign(window, { scenario })
