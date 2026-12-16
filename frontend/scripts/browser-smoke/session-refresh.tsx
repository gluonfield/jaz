import { historyPage } from '../historyPage'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { QueuedPromptList } from '@/components/session/QueuedPromptList'
import { useLiveSessionSend } from '@/components/session/useLiveSessionSend'
import type { Session, SessionMessages } from '@/lib/api/types'
import { useSessionEvents } from '@/lib/hooks/useSessionEvents'
import { useSessionHistory } from '@/lib/hooks/useSessionHistory'
import { useSessionQueue } from '@/lib/hooks/useSessionQueue'
import { apiServerCapabilities, apiServerMode, setApiServerMode } from '@/lib/api/client'
import type { Queue } from '@/lib/api/canonicalThreadTypes'
import { keys } from '@/lib/query/keys'
import { outbox } from '@/lib/outbox'

export async function exerciseSessionRefresh(): Promise<void> {
  const mode = apiServerMode()
  const capabilities = apiServerCapabilities()
  setApiServerMode('local', { queue_mutations: true })
  const originalFetch = window.fetch
  const id = 'session-refresh'
  let session: Session = {
    id, slug: id, title: 'Working', runtime: 'acp', status: 'running',
    created_at: '2026-10-29T12:00:00Z', updated_at: '2026-10-29T12:00:00Z', last_attention_at: '2026-10-29T12:00:00Z',
  }
  const pending: Queue = { queue: [], pending_steers: [], allowed_actions: ['delete', 'edit', 'reorder'], revision: 'start' }
  let messages: SessionMessages['messages'] = []
  const page = (): SessionMessages => ({ session: structuredClone(session), messages, events: [], ...historyPage(messages.length, messages.length ? 1 : 0) })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined
  let hold = false
  let release: (() => void) | undefined
  let finishDelete: (() => void) | undefined
  let queue: ReturnType<typeof useSessionQueue>
  let send: ReturnType<typeof useLiveSessionSend>['send']
  const ack = Promise.withResolvers<void>()
  const direct = 'Correct the title'
  let directTurnID: string
  let sawInline = false
  let disappeared = false
  let flashed = false
  const emit = (type: string) => {
    const event = { session_id: id, type, at: new Date().toISOString() }
    stream!.enqueue(new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify(event)}\n\n`))
  }
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.href)
    if (url.pathname === '/v1/auth/check') return Response.json({})
    if (url.pathname === `/v1/threads/${id}/outbox`) return Response.json([])
    if (url.pathname === `/v1/threads/${id}/events`) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller
          init?.signal?.addEventListener('abort', () => controller.close(), { once: true })
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    }
    if (url.pathname === `/v1/threads/${id}/turns`) {
      const message = JSON.parse(String(init?.body))
      const turn = { id: 'turn-' + message.client_request_id, thread_id: id, actor_user_id: 'user', client_request_id: message.client_request_id, status: 'queued', created_at: new Date().toISOString(), turn_epoch: 0 }
      if (message.mode === 'steer') directTurnID = turn.id
      pending.queue = [{ ...turn, message }]
      queueMicrotask(() => emit('queue_updated'))
      if (message.mode === 'steer') await ack.promise
      return Response.json({ turn, queued: true, replayed: false }, { status: 202 })
    }
    if (url.pathname === `/v1/threads/${id}/queue`) {
      if (init?.method === 'POST' && JSON.parse(String(init.body)).op === 'delete') {
        await new Promise<void>((resolve) => { finishDelete = resolve })
        pending.queue = []
      }
      return Response.json(pending)
    }
    if (!url.pathname.startsWith(`/v1/threads/${id}`)) return originalFetch(input, init)
    const value = url.pathname.endsWith('/messages') ? page() : structuredClone(session)
    if (!hold) return Response.json(value)
    hold = false
    return new Promise<Response>((resolve, reject) => {
      release = () => resolve(Response.json(value))
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
    })
  }
  function Thread() {
    const history = useSessionHistory(id, (message) => {
      throw new Error(message)
    })
    useSessionEvents(id, history.data)
    const live = useLiveSessionSend({ sessionId: id, history: history.data, onCriticalError: (error) => { throw new Error(error) } })
    send = live.send
    const current = useSessionQueue(id, history.data, live.messages)
    queue = current
    useLayoutEffect(() => {
      const inline = live.messages.filter((message) => message.content === direct).length === 1
      if (sawInline && !inline) disappeared = true
      if (inline) sawInline = true
      for (const item of [...(current?.list?.prompts ?? []), ...(current?.pendingSteers ?? [])]) {
        if (item.id === directTurnID) flashed = true
      }
    })
    return <>
      <p data-session>{history.data?.session.title} {history.data?.session.status}</p>
      <p data-messages>{live.messages.map((message) => message.content).join('\n')}</p>
      {queue?.list && <QueuedPromptList {...queue.list} />}
    </>
  }
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  const until = async (check: () => boolean) => {
    const deadline = performance.now() + 3000
    while (!check()) {
      if (performance.now() > deadline) throw new Error('Session refresh: ' + check.toString())
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  const visible = (text: string) => [...element.querySelectorAll('p')].some((node) => node.textContent === text)
  try {
    root.render(<StrictMode><QueryClientProvider client={client}><Thread /></QueryClientProvider></StrictMode>)
    await until(() => stream !== undefined && visible('Working running'))
    // Deliver an older server's queue snapshot before the POST returns, then
    // move the same ID through a pending steer and a late history refresh.
    const sending = send!(direct, {}, () => false)
    const snapshot = () => client.getQueryData<Queue>(keys.sessionQueue(id))
    const inline = () => element.querySelector('[data-messages]')?.textContent === direct
    await until(() => inline() && snapshot()?.queue[0]?.message.text === direct)
    const [waiting] = pending.queue
    ack.resolve()
    await sending
    const other = { ...waiting, id: 'other-turn', client_request_id: 'other-request' }
    pending.queue = [waiting, other]
    pending.pending_steers = pending.queue.map((turn) => ({ ...turn, status: 'steered' }))
    emit('queue_updated')
    await until(() => queue?.pendingSteers.some((item) => item.id === other.id) === true)
    if (queue!.list || queue!.pendingSteers.length !== 1) throw new Error('Steer appeared twice during promotion')
    messages = [{ seq: 1, role: 'user', from_user: true, content: direct, client_message_id: waiting.client_request_id, blocks: [], created_at: waiting.created_at }]
    emit('session')
    await until(() => !outbox(id).length && inline() && !client.isFetching())
    if (flashed) throw new Error('Normal Send appeared in queue or pending steers')
    if (disappeared) throw new Error('Normal Send lost its transcript position during refresh')
    pending.queue = []
    pending.pending_steers = []
    hold = true
    emit('session')
    await until(() => Boolean(release))
    await queue!.append.prompt('Keep this acknowledged instruction')
    await until(() => visible('Keep this acknowledged instruction') && !client.isFetching())
    release!()
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (!visible('Keep this acknowledged instruction') || client.getQueryData<Queue>(keys.sessionQueue(id))?.queue.length !== 1) {
      throw new Error('A stale session read erased the acknowledged queued message')
    }
    element.querySelector<HTMLButtonElement>('button[aria-label="Delete queued prompt"]')!.click()
    await until(() => Boolean(finishDelete))
    const next = queue!.append.prompt('Run after this turn')
    await new Promise(requestAnimationFrame)
    finishDelete!()
    await next
    await until(() => visible('Run after this turn') && !visible('Keep this acknowledged instruction') && !client.isFetching())
    session = { ...session, title: 'Finished', status: 'idle' }
    pending.queue = []
    messages = [...messages, { seq: 2, role: 'user', from_user: true, content: 'Run after this turn', blocks: [], created_at: new Date().toISOString() }]
    emit('session')
    await until(() => visible('Finished idle') && !element.querySelector('button[aria-label="Delete queued prompt"]'))
    if (element.querySelector('[data-messages]')?.textContent !== direct + '\nRun after this turn') {
      throw new Error('A session refresh did not retain the consumed prompt in history')
    }
  } finally {
    ack.resolve()
    release?.()
    root.unmount()
    client.clear()
    element.remove()
    setApiServerMode(mode, capabilities)
    window.fetch = originalFetch
  }
}
