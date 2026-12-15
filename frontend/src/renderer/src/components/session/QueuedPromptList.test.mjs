import { expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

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

for (const pending of [false, true]) {
  test(`queued attachment gains Steer when the turn starts with a ${pending ? 'pending' : 'loaded'} queue`, async () => {
    const original = { fetch, window: globalThis.window, mode: apiServerMode(), capabilities: apiServerCapabilities() }
    globalThis.window = { addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {} }
    const client = new QueryClient()
    const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: { addEventListener() {} }, addEventListener() {} })
    const history = { session: { id: 'thread', status: 'running' }, replay_cursor: 7, messages: [] }
    const item = { id: 'waiting', message: { text: '', attachment_ids: ['image'] } }
    const actions = ['edit', 'delete', 'reorder']
    const ready = Promise.withResolvers()
    const steerable = Promise.withResolvers()
    let active = false
    let refreshes = 0
    let stream
    let list
    function Thread() {
      useSessionEvents('thread', history)
      list = useSessionQueue('thread', history, []).list
      if (list) ready.resolve()
      if (list?.onSteer) steerable.resolve()
      return null
    }
    setApiServerMode('local', { queue_mutations: true })
    globalThis.fetch = async (url, { signal }) => {
      if (new URL(url).pathname === '/v1/threads/thread/events') {
        return new Response(new ReadableStream({ start(controller) { stream = controller } }))
      }
      expect(new URL(url).pathname).toBe('/v1/threads/thread/queue')
      const allowed_actions = active ? [...actions, 'steer'] : actions
      if (active) refreshes++
      else if (pending) {
        ready.resolve()
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      }
      return Response.json({ queue: [item], allowed_actions })
    }
    try {
      flushSync(() => root.render(createElement(QueryClientProvider, { client }, createElement(Thread))))
      await ready.promise
      if (!pending) expect(renderToStaticMarkup(createElement(QueuedPromptList, list))).not.toContain('Steer')
      active = true
      const running = { type: 'acp', session_id: 'thread', seq: 8, acp: { id: 'thread', state: 'running' } }
      const events = pending ? [{ type: 'session', session_id: 'thread' }, running] : [running]
      stream.enqueue(new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')))
      const timeout = setTimeout(() => steerable.reject(new Error('Steer did not appear')), 1500)
      await steerable.promise
      clearTimeout(timeout)
      const queue = renderToStaticMarkup(createElement(QueuedPromptList, list))
      expect(queue).toContain('lucide-paperclip')
      expect(queue).toContain('Steer')
      expect(refreshes).toBe(1)
    } finally {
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
