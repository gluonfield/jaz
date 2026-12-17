import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { BotChat } from '@/components/bots/BotChat'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'
import { ThreadView } from '@/components/session/ThreadView'
import { ToastProvider } from '@/components/ui/toast'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import type { Bot, ChatMessage, SessionEvent, SessionMessages } from '@/lib/api/types'
import { outbox } from '@/lib/outbox'
import { keys } from '@/lib/query/keys'
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { TitlebarProvider } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { historyPage } from '../historyPage'

// The real thread view, as a regular thread with a long history and as a bot's
// short chat, over a backend that lives in the page: it records a send only
// when the scenario lets the send's request through.
const bot: Bot = { id: 'bot', kind: 'bot', name: 'Paint Bot', avatar: { shape: 'circle', color: 'blue' }, unread: false, status: 'idle', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' }
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString()
const said = (seq: number, role: 'user' | 'assistant', content: string): ChatMessage => ({
  seq, role, content, created_at: at(seq), from_user: role === 'user' || undefined, blocks: [{ type: 'text', text: content }],
})
const histories = new Map<string, SessionMessages>()
function store(id: string, messages: ChatMessage[], events: SessionEvent[] = []) {
  const head = Math.max(...messages.map(({ seq }) => seq), ...events.map(({ seq }) => seq))
  const { history_view: _view, ...page } = historyPage(head, 1)
  histories.set(id, {
    session: { id, slug: id, runtime: 'acp', status: 'idle', created_at: at(0), updated_at: at(head) },
    messages, events, ...page,
  } as SessionMessages)
}
const reply = (seq: number, text: string): SessionEvent => ({ seq, session_id: bot.id, at: at(seq), type: 'room_message', room_message: { speaker: 'bot', bot_id: bot.id, name: bot.name, text } })
const conversation = Array.from({ length: 16 }, (_, index) => said(index + 2, index % 2 ? 'assistant' : 'user', `Message ${index + 2} `.repeat(index % 2 ? 12 : 3).trim()))

let receipt = Promise.withResolvers<void>()
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  const thread = url.pathname.match(/^\/v1\/(?:threads|sessions)\/([^/]+)(\/.*)?$/)
  const history = thread && histories.get(thread[1])
  if (thread && history && thread[2] === '/messages') return Response.json(history)
  if (thread && history && thread[2] === '/attachments') {
    const file = (init?.body as FormData).get('file') as File
    return Response.json({ id: 'attachment-1', name: file.name, mime_type: 'text/plain', size: file.size })
  }
  if (thread && history && thread[2] === '/turns') {
    const turn = JSON.parse(String(init?.body))
    await receipt.promise
    const seq = (history.latest_event_seq ?? 0) + 1
    const blocks = [{ type: 'text' as const, text: turn.text }, ...(turn.attachment_ids ?? []).map((id: string) => ({ type: 'attachment' as const, id, name: 'notes.txt', mime_type: 'text/plain' }))]
    store(history.session.id, [...history.messages, { ...said(seq, 'user', turn.text), created_at: new Date().toISOString(), client_message_id: turn.client_request_id, blocks }], history.events)
    return Response.json({ queued: false, replayed: false, turn: { id: `turn-${seq}` } })
  }
  if (thread && thread[2] === '/outbox') return Response.json([])
  if (thread && thread[2] === '/queue') return Response.json({ queue: [], pending_steers: [] })
  return Response.json({ error: 'not found' }, { status: 404 })
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
const element = document.createElement('div')
element.style.cssText = 'position:fixed;inset:0;display:flex;background:var(--color-bg)'
document.body.append(element)
const content = document.createElement('div')
content.style.cssText = 'flex:1;min-width:0;height:100%'
const slot = document.createElement('div')
slot.className = 'contents'
element.append(content, slot)
const root = createRoot(content)

function mount(id: string) {
  client.clear()
  client.setQueryData(mcpEntrypointsQuery.queryKey, [])
  client.setQueryData(keys.computerSettings, { enabled: false })
  client.setQueryData(keys.sessionOverview(id), { threads: [], subagents: [] })
  client.setQueryData(keys.sessionRepo(id), { git: false })
  const chat = id === bot.id ? (view: Parameters<NonNullable<Parameters<typeof ThreadView>[0]['chat']>>[0]) => <BotChat {...view} bot={bot} bots={[bot]} newBot={false} /> : undefined
  const route = createRootRoute({
    component: () => <TitlebarProvider><BrowserWorkspace><SidePanelStateProvider>
      <div className="flex h-full"><ThreadView sessionId={id} chat={chat} /></div>
    </SidePanelStateProvider></BrowserWorkspace></TitlebarProvider>,
  })
  const router = createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })
  flushSync(() => root.render(<QueryClientProvider client={client}><ToastProvider><VoiceProvider>
    <SidePanelSlot value={{ slot, row: element }}><RouterProvider router={router} /></SidePanelSlot>
  </VoiceProvider></ToastProvider></QueryClientProvider>))
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
async function until(label: string, check: () => unknown) {
  const deadline = performance.now() + 8000
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`${label}: ${element.innerText.slice(-300)}`)
    await frame()
  }
}
const viewport = () => element.querySelector<HTMLElement>('.scrollbar-quiet.overflow-y-auto')!
const rowsOf = () => viewport().firstElementChild!.firstElementChild as HTMLElement
const rowWith = (text: string) => [...element.querySelectorAll('p')].find((node) => node.textContent === text)?.closest<HTMLElement>('[data-message-seq], [aria-busy] > div') ?? undefined
const moving = () => [rowsOf(), ...rowsOf().querySelectorAll('*')].filter((node) => node.getAnimations().length).length
const motionOf = (animation: Animation) => [...new Set((animation.effect as KeyframeEffect).getKeyframes().flatMap((keyframe) => Object.keys(keyframe).filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key))))].sort()
const pinned = () => Math.abs(viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop) < 2
// Where a node stands in the next frame as painted: a probe observed after the
// thread's own resize handling reads it last before the paint.
const probe = document.createElement('div')
probe.style.cssText = 'position:fixed;width:1px;height:1px'
document.body.append(probe)
const painted = (node: Element) => new Promise<number>((resolve) => requestAnimationFrame(() => {
  const observer = new ResizeObserver(() => {
    observer.disconnect()
    resolve(node.getBoundingClientRect().top)
  })
  observer.observe(probe)
}))

// Opens a thread, pages in an older message, sends one with a file, follows
// the message above it frame by frame while the send comes in, then lets the
// send settle into its saved message and reopens the thread.
async function exercise(id: string, earlier: string, previous: string) {
  mount(id)
  await until('history did not open', () => rowWith(previous))
  await frame()
  await frame()
  const opened = moving()
  const history = client.getQueryData<SessionMessages>(keys.sessionMessages(id))!
  client.setQueryData(keys.sessionMessages(id), { ...history, messages: [said(1, 'user', earlier), ...history.messages] })
  await until('older history did not page in', () => rowWith(earlier))
  await frame()
  const paged = moving()

  const input = element.querySelector<HTMLTextAreaElement>('textarea')!
  const files = new DataTransfer()
  files.items.add(new File(['Quarterly numbers'], 'notes.txt', { type: 'text/plain' }))
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }))
  const text = `Sent to ${id}`
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  const button = () => element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')
  await until('the file did not upload', () => button() && !button()!.disabled)
  const anchor = rowWith(previous)!
  let before = NaN
  for (let still = 0; still < 3; ) {
    const top = await painted(anchor)
    still = top === before ? still + 1 : 0
    before = top
  }
  await new Promise((resolve) => setTimeout(resolve))
  receipt = Promise.withResolvers<void>()
  button()!.click()
  const path: number[] = []
  let sent: HTMLElement | undefined
  let entrance: string[][] = []
  let glides = 0
  const deadline = performance.now() + 3000
  while (performance.now() < deadline) {
    const top = await painted(anchor)
    sent ??= rowWith(text)
    if (!sent) continue
    if (!path.length) entrance = sent.getAnimations().map(motionOf)
    path.push(Math.round(before - top))
    glides = Math.max(glides, rowsOf().getAnimations().length)
    if (!sent.getAnimations().length && !rowsOf().getAnimations().length) break
  }
  const file = sent?.querySelector('[title="notes.txt"]')
  const sending = { entrance, glides, pinned: pinned(), file: Boolean(file) }

  receipt.resolve()
  await until('the send never settled', () => !outbox(id).length && client.getQueryData<SessionMessages>(keys.sessionMessages(id))?.messages.some((message) => message.content === text))
  await frame()
  await frame()
  const settled = { sameRow: rowWith(text) === sent, sameFile: Boolean(file?.isConnected), row: sent?.getAnimations().length, glides: rowsOf().getAnimations().length, pinned: pinned() }

  mount(id)
  await until('the thread did not reopen', () => rowWith(text))
  await frame()
  await frame()
  return { opened, paged, sending, path, settled, reopened: moving() }
}

declare global {
  interface Window {
    scenario: () => Promise<unknown>
  }
}

window.scenario = async () => {
  store('thread', conversation)
  store(bot.id, [said(2, 'user', 'Hello bot')], [reply(3, 'Hello there')])
  const thread = await exercise('thread', 'Earlier message', 'Message 17 '.repeat(12).trim())
  const chat = await exercise(bot.id, 'Earlier bot message', 'Hello there')
  root.render(null)
  return { thread, bot: chat }
}
