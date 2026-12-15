import { expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { keys } from '@/lib/query/keys'

const previousWindow = globalThis.window
const previousStorage = globalThis.localStorage
const previousDocument = globalThis.document
globalThis.window ??= { addEventListener: () => {} }
globalThis.localStorage ??= { getItem: () => null }
globalThis.document ??= {
  documentElement: { classList: { toggle: () => {} }, style: { removeProperty: () => {} } },
}
const { QueuedPromptList } = await import('./QueuedPromptList')
const { apiServerCapabilities, apiServerMode, setApiServerMode } = await import('@/lib/api/client')
const { useSessionEvents } = await import('@/lib/hooks/useSessionEvents')
const { useSessionQueue } = await import('@/lib/hooks/useSessionQueue')
globalThis.window = previousWindow
globalThis.localStorage = previousStorage
globalThis.document = previousDocument

test('unsupported live steering leaves queued prompts editable and removable', () => {
  const props = {
    prompts: [{ id: 'waiting', text: 'Continue after the current turn' }],
    onDelete: () => {},
    onEdit: () => {},
    onReorder: () => {},
  }
  const queue = renderToStaticMarkup(createElement(QueuedPromptList, props))
  expect(queue).toContain('Continue after the current turn')
  expect(queue).toContain('Edit queued prompt')
  expect(queue).toContain('Delete queued prompt')
  expect(queue).not.toContain('Steer')
  expect(renderToStaticMarkup(createElement(QueuedPromptList, { ...props, onSteer: () => {} }))).toContain('Steer')
})

for (const initial of ['connecting', 'loaded', 'pending']) {
  test(`queued attachment gains Steer and stays promoted (initial queue ${initial})`, async () => {
    const original = { fetch, window: globalThis.window, mode: apiServerMode(), capabilities: apiServerCapabilities() }
    const client = new QueryClient()
    const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: { addEventListener() {} }, addEventListener() {} })
    const history = { session: { id: 'thread', status: 'running' }, replay_cursor: 7, messages: [] }
    const item = { id: 'waiting', message: { text: '', attachment_ids: ['image'] } }
    const actions = ['edit', 'delete', 'reorder']
    const queryKey = keys.sessionQueue('thread')
    const connect = Promise.withResolvers()
    const ready = Promise.withResolvers()
    const steerable = Promise.withResolvers()
    const promoted = Promise.withResolvers()
    const deadline = Promise.withResolvers()
    let delayed
    let active = false
    let refreshes = 0
    let stream
    let list
    function Thread() {
      useSessionEvents('thread', history)
      const queue = useSessionQueue('thread', history, [])
      list = queue.list
      if (list) ready.resolve()
      if (list?.onSteer) steerable.resolve()
      if (queue.pendingSteers.length) promoted.resolve()
      return null
    }
    globalThis.window = { addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {} }
    setApiServerMode('local', { queue_mutations: true })
    globalThis.fetch = async (url, { signal, method, body }) => {
      const { pathname } = new URL(url)
      if (pathname === '/v1/threads/thread/events') {
        if (initial === 'connecting') await connect.promise
        return new Response(new ReadableStream({
          start(controller) { stream = controller },
          pull() { if (initial === 'pending') ready.resolve() },
        }, { highWaterMark: 0 }))
      }
      expect(pathname).toBe('/v1/threads/thread/queue')
      if (method === 'POST') {
        expect(JSON.parse(body)).toEqual({ op: 'steer', id: item.id })
        return Response.json({ queue: [], pending_steers: [item], allowed_actions: actions })
      }
      if (delayed) await delayed.promise
      const allowed_actions = active ? [...actions, 'steer'] : actions
      if (active) refreshes++
      else if (initial !== 'loaded') {
        if (initial === 'connecting') ready.resolve()
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      }
      return Response.json({ queue: [item], allowed_actions })
    }
    const timeout = setTimeout(() => deadline.reject(new Error('Queue did not settle')), 2000)
    try {
      flushSync(() => root.render(createElement(QueryClientProvider, { client }, createElement(Thread))))
      await Promise.race([ready.promise, deadline.promise])
      if (initial === 'loaded') expect(renderToStaticMarkup(createElement(QueuedPromptList, list))).not.toContain('Steer')
      active = true
      if (initial === 'connecting') connect.resolve()
      else {
        const running = { type: 'acp', session_id: 'thread', seq: 8, acp: { id: 'thread', state: 'running' } }
        const events = initial === 'pending' ? [{ type: 'session', session_id: 'thread' }, running] : [running]
        stream.enqueue(new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')))
      }
      await Promise.race([steerable.promise, deadline.promise])
      const queue = renderToStaticMarkup(createElement(QueuedPromptList, list))
      expect(queue).toContain('lucide-paperclip')
      expect(queue).toContain('Steer')
      expect(refreshes).toBe(1)

      delayed = Promise.withResolvers()
      const staleRead = client.refetchQueries({ queryKey })
      list.onSteer(item.id)
      await Promise.race([promoted.promise, deadline.promise])
      delayed.resolve()
      await staleRead
      expect(client.getQueryData(queryKey).queue).toEqual([])
    } finally {
      clearTimeout(timeout)
      connect.resolve()
      delayed?.resolve()
      root.unmount()
      await new Promise(setImmediate)
      client.clear()
      stream?.close()
      globalThis.fetch = original.fetch
      globalThis.window = original.window
      setApiServerMode(original.mode, original.capabilities)
    }
  })
}
