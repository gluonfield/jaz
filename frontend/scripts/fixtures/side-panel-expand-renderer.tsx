import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'
import { ThreadView } from '@/components/session/ThreadView'
import { Route } from '@/routes/__root'
import { historyPage } from '../historyPage'

Object.assign(window, { __JAZ_RELEASE__: { version: '1', notes: [] } })
const id = 'thread'
const created_at = new Date().toISOString()
const session = { id, slug: id, title: 'Production planning', runtime: 'acp', status: 'idle', created_at, updated_at: created_at, runtime_ref: { agent: 'codex', cwd: '/work' } }
const messages = [
  'Compare the two lines.',
  'The second line is faster. '.repeat(180),
  'Open the hourly totals.',
  'Here are the [hourly totals](/work/output.html).',
].map((content, index) => ({ seq: index + 1, role: index % 2 ? 'assistant' : 'user', created_at, content, blocks: [{ type: 'text', text: content }] }))

window.fetch = async (input) => {
  const path = new URL(String(input), location.href).pathname
  if (path.endsWith('/threads')) return Response.json({ threads: [session] })
  if (path.endsWith('/messages')) return Response.json({ session, messages, events: [], ...historyPage(messages.length, 1) })
  if (path.endsWith('/events')) return new Response(new ReadableStream())
  if (path.endsWith('/outbox')) return Response.json([])
  if (path.endsWith('/queue')) return Response.json({ queue: [], pending_steers: [] })
  if (path.endsWith('/file')) return new Response('<h1>Hourly totals</h1><script>onload = () => parent.postMessage("loaded", "*")</script>')
  return new Response(null, { status: 404 })
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
let threadRenders = 0
const details = () => {
  threadRenders++
  return null
}
const router = createRouter({
  routeTree: Route.addChildren([createRoute({ getParentRoute: () => Route, path: '/sessions/$sessionId', component: () => <ThreadView sessionId={id} details={details} /> })]),
  history: createMemoryHistory({ initialEntries: ['/sessions/thread'] }),
})
document.body.style.height = '100vh'
createRoot(document.body).render(
  <QueryClientProvider client={client}>
    <BrowserWorkspace>
      <SidePanelStateProvider><RouterProvider router={router} /></SidePanelStateProvider>
    </BrowserWorkspace>
  </QueryClientProvider>,
)

const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const until = async (check: () => unknown) => {
  const deadline = performance.now() + 5000
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${check} — ${document.body.innerText.slice(-400)}`)
    await new Promise(requestAnimationFrame)
  }
}
const settleLayout = async () => {
  await new Promise(requestAnimationFrame)
  await Promise.allSettled(document.getAnimations()
    .filter((a) => a instanceof CSSTransition && ['width', 'opacity'].includes(a.transitionProperty))
    .map((a) => a.finished))
}
const expand = async () => {
  button('Expand side panel')!.click()
  await until(() => button('Exit full view'))
  await settleLayout()
}
let loads = 0
window.addEventListener('message', (event) => {
  if (event.data === 'loaded') loads++
})

Object.assign(window, {
  scenario: async () => {
    const link = () => document.querySelector<HTMLElement>('main [role=link]')
    await until(link)
    link()!.click()
    await until(() => loads && button('Expand side panel'))
    await settleLayout()
    const resize = () => document.querySelector<HTMLElement>('[aria-label="Resize side panel"]')
    const frame = document.querySelector('iframe')!
    const chat = link()!.closest<HTMLElement>('.overflow-y-auto')!
    const main = document.querySelector('main')!
    const before = frame.offsetWidth
    resize()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await until(() => frame.offsetWidth > before)
    await settleLayout()
    const resized = frame.offsetWidth
    chat.scrollTop = 100
    await until(() => button('Scroll to latest message'))
    const widths = new Set([resized])
    const chatWidths = new Set([chat.offsetWidth])
    const observer = new ResizeObserver(() => {
      widths.add(frame.offsetWidth)
      chatWidths.add(chat.offsetWidth)
    })
    observer.observe(frame)
    observer.observe(chat)
    const beforeExpand = threadRenders
    await expand()
    const expanded = frame.getBoundingClientRect()
    const fileLink = link()!
    fileLink.focus({ preventScroll: true })
    const hidden = !fileLink.checkVisibility({ opacityProperty: true }) && document.activeElement !== fileLink && !resize()
    const exit = button('Exit full view')!
    const exitText = exit.innerText
    const bounds = exit.getBoundingClientRect()
    const icon = exit.querySelector('svg')!.getBoundingClientRect()
    const exitFits = icon.width > 0 && icon.left >= bounds.left && bounds.right <= expanded.right && exit.scrollWidth <= exit.clientWidth
    exit.click()
    await until(() => button('Expand side panel'))
    await settleLayout()
    observer.disconnect()
    const rerenders = threadRenders - beforeExpand
    const splitText = button('Expand side panel')!.innerText
    const split = frame.getBoundingClientRect()
    fileLink.focus({ preventScroll: true })
    const restored = frame.offsetWidth === resized && !!resize() && document.activeElement === fileLink && chat.scrollTop === 100
    const fillsRow = expanded.left === main.getBoundingClientRect().left && expanded.right === split.right

    await expand()
    button('New tab')!.click()
    await until(() => button('Close New tab'))
    if (!button('Hide sidebar')) throw new Error('Opening a tab while expanded collapsed the sidebar')
    button('Close New tab')!.click()
    await until(() => frame.offsetWidth > 0)
    const toggle = button('Hide sidebar')!
    const box = toggle.getBoundingClientRect()
    const reachable = toggle.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    toggle.click()
    await until(() => button('Show sidebar') && frame.offsetWidth > expanded.width)
    button('Side Panel')!.click()
    await until(() => main.checkVisibility() && frame.offsetWidth === 0)
    button('Side Panel')!.click()
    await until(() => button('Expand side panel') && frame.offsetWidth === resized)
    button('Show sidebar')!.click()
    await until(() => button('Hide sidebar'))
    button('New tab')!.click()
    await until(() => button('Close New tab') && button('Show sidebar'))
    await expand()
    button('Details')!.click()
    await until(() => button('Details')?.getAttribute('aria-pressed') === 'true')
    await settleLayout()
    if (!main.checkVisibility() || button('Expand side panel') || button('Exit full view')) {
      throw new Error('Overview must restore the split without full view controls')
    }
    return { hidden, fillsRow, exitText, exitFits, splitText, restored, reachable, rerenders, loads, mounted: frame.isConnected, widths: widths.size, chatWidths: chatWidths.size }
  },
})
