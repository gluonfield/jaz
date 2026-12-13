import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { connectRemote, disconnectBackend } from '@/lib/connection'
import { BotChat } from '@/components/bots/BotChat'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'
import { ThreadView } from '@/components/session/ThreadView'
import { ToastProvider } from '@/components/ui/toast'
import type { Bot, SessionMessages } from '@/lib/api/types'
import { outbox } from '@/lib/outbox'
import { keys } from '@/lib/query/keys'
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { TitlebarProvider } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'

export async function exerciseSendAppear() {
  const backend = await window.smoke.backend()
  const error = await connectRemote(backend)
  if (error) throw new Error(error)
  const { thread, bot }: { thread: string; bot: Bot } = await fetch(backend + '/exercise-chats').then(response => response.json())
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:0;display:flex;z-index:100;background:var(--color-bg)'
  document.body.append(element)
  const content = document.createElement('div')
  content.className = 'min-w-0 flex-1'
  const panel = document.createElement('div')
  element.append(content, panel)
  const root = createRoot(content)
  const queuedRows = new Set<string>()
  const queueObserver = new MutationObserver(() => {
    for (const button of element.querySelectorAll('[aria-label="Drag to reorder"]')) {
      const text = button.parentElement?.querySelector('p')?.textContent
      if (text) queuedRows.add(text)
    }
  })
  queueObserver.observe(content, { childList: true, subtree: true, characterData: true })
  const originalFetch = window.fetch
  const queueCalls: string[] = []
  window.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input, location.href).pathname
    if (path.endsWith('/queue')) queueCalls.push(path)
    return originalFetch(input, init)
  }
  const until = async (label: string, check: () => boolean) => {
    const deadline = performance.now() + 8000
    while (!check()) {
      if (performance.now() > deadline) throw new Error(label + ' ' + element.innerText.slice(-350))
      await new Promise(requestAnimationFrame)
    }
  }
  const mount = (id: string, overview = false) => {
    const route = createRootRoute({
      component: () => <TitlebarProvider><BrowserWorkspace><SidePanelStateProvider>
        <div className="flex h-full">
          <ThreadView sessionId={id} openDetails={overview} chat={id === bot.id && !overview ? view => <BotChat {...view} bot={bot} bots={[bot]} newBot={false} /> : undefined} />
        </div>
      </SidePanelStateProvider></BrowserWorkspace></TitlebarProvider>,
    })
    const router = createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })
    flushSync(() => root.render(<QueryClientProvider client={client}><ToastProvider><VoiceProvider>
      <SidePanelSlot value={{ slot: panel, row: element }}><RouterProvider router={router} /></SidePanelSlot>
    </VoiceProvider></ToastProvider></QueryClientProvider>))
  }
  const input = () => element.querySelector<HTMLTextAreaElement>('textarea')!
  const send = () => element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!
  const type = async (text: string) => {
    await until('No composer', () => Boolean(input()))
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), text)
    input().dispatchEvent(new Event('input', { bubbles: true }))
    await until('Cannot send ' + text, () => Boolean(send() && !send().disabled))
  }
  const visible = (text: string) => element.innerText.split('\n').filter(line => line.trim() === text).length === 1
  const menu = () => document.body.innerText.split('\n').includes('Queue')
  const submitShortcut = () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
  const later = 'Only after this turn'
  try {
    for (const id of [thread, bot.id]) {
      const history = () => client.getQueryData<SessionMessages>(keys.sessionMessages(id))
      const saved = (text: string) => history()?.messages.filter(m => m.content === text && m.from_user && m.client_message_id).length === 1
      const first = 'First message, block until cancelled'
      const next = 'Follow up while busy'
      mount(id)
      await type(first)
      send().click()
      await until('Missing opening message', () => visible(first) && saved(first) && history()?.session.status === 'running')
      await type(id === thread ? later : next)
      const box = send().getBoundingClientRect()
      await window.smoke.pointer('mouseMove', box.x + box.width / 2, box.y + box.height / 2)
      if (id === thread) {
        await until('Regular thread lost Queue', menu)
        await window.smoke.pointer('mouseMove', 2, 2)
        submitShortcut()
        await until('Regular thread failed to queue', () => Boolean(element.querySelector('[aria-label="Delete queued prompt"]')) && visible(later))
        if (saved(later)) throw new Error('Queue submitted a prompt during the active turn')
        await type(next)
        send().click()
      } else {
        await new Promise(requestAnimationFrame)
        if (menu()) throw new Error('Busy bot offered Queue')
        submitShortcut()
      }
      await until('Send failed to steer the active turn', () => visible(next) && saved(next) && visible('hello from native steer'))
      if (id === thread) {
        await until('Queued message failed to drain', () => saved(later) && !element.querySelector('[aria-label="Delete queued prompt"]'))
        const order = history()!.messages.map(message => message.content)
        if (order.indexOf(next) >= order.indexOf(later)) throw new Error('Send ran behind a queued prompt')
      }
      await until('Send has not settled', () => !client.isFetching() && !outbox(id).length)
      flushSync(() => root.render(null))
      client.clear()
      mount(id, true)
      await until('Missing persisted send after reopening', () => visible(first) && visible(next) && !client.isFetching())
      await until('Missing thread overview', () => panel.innerText.includes('Archive thread'))
      if (Boolean(panel.querySelector('[aria-label="Queue Archive thread"]')) !== (id === thread)) {
        throw new Error('Only regular threads should offer queued actions')
      }
      flushSync(() => root.render(null))
    }
    if (!queueCalls.length || queueCalls.some(path => !path.endsWith('/' + thread + '/queue'))) {
      throw new Error('Only the regular thread should access its queue: ' + queueCalls.join(', '))
    }
    if (queuedRows.size !== 1 || !queuedRows.has(later)) {
      throw new Error('Only explicit Queue should ever render a row: ' + [...queuedRows].join(', '))
    }
  } finally {
    queueObserver.disconnect()
    root.unmount()
    element.remove()
    client.clear()
    window.fetch = originalFetch
    disconnectBackend()
  }
}
