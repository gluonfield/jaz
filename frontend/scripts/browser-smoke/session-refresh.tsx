import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueuedPromptList } from '@/components/session/QueuedPromptList'
import type { Session, SessionMessages } from '@/lib/api/types'
import { useSessionEvents } from '@/lib/hooks/useSessionEvents'
import { useSessionHistory } from '@/lib/hooks/useSessionHistory'
import { useSessionQueue } from '@/lib/hooks/useSessionQueue'
import { apiServerCapabilities, apiServerMode, setApiServerMode } from '@/lib/api/client'
import type { Queue } from '@/lib/api/canonicalThreadTypes'
import { keys } from '@/lib/query/keys'

export async function exerciseSessionRefresh(): Promise<void> {
  const mode = apiServerMode()
  const capabilities = apiServerCapabilities()
  setApiServerMode('local', { queue_mutations: true })
  const originalFetch = window.fetch
  const originalEventSource = window.EventSource
  const id = 'session-refresh'
  let session: Session = {
    id, slug: id, title: 'Working', runtime: 'acp', status: 'running',
    created_at: '2026-10-29T12:00:00Z', updated_at: '2026-10-29T12:00:00Z', last_attention_at: '2026-10-29T12:00:00Z',
  }
  const pending: Queue = { queue: [], pending_steers: [], allowed_actions: ['delete', 'edit', 'reorder'], revision: 'start' }
  let messages: SessionMessages['messages'] = []
  const page = (): SessionMessages => ({ session: structuredClone(session), messages, events: [], history_revision: 1, latest_event_seq: 1, has_earlier: false })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const sources: EventTarget[] = []
  let hold = false
  let release: (() => void) | undefined
  let finishDelete: (() => void) | undefined
  let queue: ReturnType<typeof useSessionQueue>
  window.EventSource = class extends EventTarget {
    constructor() {
      super()
      sources.push(this)
    }
    close() {}
  } as unknown as typeof EventSource
  const emit = (type: string) => sources.at(-1)!.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ session_id: id, type, at: new Date().toISOString() }),
  }))
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.href)
    if (url.pathname === '/v1/auth/check') return Response.json({})
    if (url.pathname === `/v1/threads/${id}/turns`) {
      const message = JSON.parse(String(init?.body))
      const turn = { id: message.client_request_id, thread_id: id, actor_user_id: 'user', client_request_id: message.client_request_id, status: 'queued', created_at: new Date().toISOString(), turn_epoch: 0 }
      pending.queue = [{ ...turn, message }]
      queueMicrotask(() => emit('queue_updated'))
      return Response.json({ turn, queued: true, replayed: false }, { status: 202 })
    }
    if (url.pathname === `/v1/threads/${id}/queue`) {
      if (init?.method === 'POST' && JSON.parse(String(init.body)).op === 'delete') {
        await new Promise<void>((resolve) => { finishDelete = resolve })
        pending.queue = []
      }
      return Response.json(pending)
    }
    if (!url.pathname.startsWith(`/v1/sessions/${id}`)) return originalFetch(input, init)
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
    queue = useSessionQueue(id, history.data)
    return <>
      <p data-session>{history.data?.session.title} {history.data?.session.status}</p>
      <p data-messages>{history.data?.messages.map((message) => message.content).join('\n')}</p>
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
    await until(() => sources.length > 0 && visible('Working running'))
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
    messages = [{ seq: 1, role: 'user', from_user: true, content: 'Run after this turn', blocks: [], created_at: new Date().toISOString() }]
    emit('session')
    await until(() => visible('Finished idle') && !element.querySelector('button[aria-label="Delete queued prompt"]'))
    if (element.querySelector('[data-messages]')?.textContent !== 'Run after this turn') {
      throw new Error('A session refresh did not retain the consumed prompt in history')
    }
  } finally {
    release?.()
    root.unmount()
    client.clear()
    element.remove()
    setApiServerMode(mode, capabilities)
    window.fetch = originalFetch
    window.EventSource = originalEventSource
  }
}
