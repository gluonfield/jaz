import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'
import { ToastProvider } from '@/components/ui/toast'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { keys } from '@/lib/query/keys'
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { TitlebarProvider } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'

// The app around a thread view, over whatever backend the fixture stands in
// with `window.fetch`.
export const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
export const element = document.createElement('div')
element.style.cssText = 'position:fixed;inset:0;display:flex;background:var(--color-bg)'
document.body.append(element)
const content = document.createElement('div')
content.style.cssText = 'flex:1;min-width:0;height:100%'
const slot = document.createElement('div')
slot.className = 'contents'
element.append(content, slot)
const root = createRoot(content)

// Opens a thread as the app does on its first visit; `show` is every later one,
// with what the app has already loaded.
export function mount(id: string, view: ReactNode) {
  client.clear()
  show(id, view)
}

export function show(id: string, view: ReactNode) {
  client.setQueryData(mcpEntrypointsQuery.queryKey, [])
  client.setQueryData(keys.computerSettings, { enabled: false })
  client.setQueryData(keys.sessionOverview(id), { threads: [], subagents: [] })
  client.setQueryData(keys.sessionRepo(id), { git: false })
  const route = createRootRoute({
    component: () => <TitlebarProvider><BrowserWorkspace><SidePanelStateProvider>{view}</SidePanelStateProvider></BrowserWorkspace></TitlebarProvider>,
  })
  const router = createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })
  flushSync(() => root.render(<QueryClientProvider client={client}><ToastProvider><VoiceProvider>
    <SidePanelSlot value={{ slot, row: element }}><RouterProvider router={router} /></SidePanelSlot>
  </VoiceProvider></ToastProvider></QueryClientProvider>))
}

export const unmount = () => root.render(null)

export const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
export async function until(label: string, check: () => unknown) {
  const deadline = performance.now() + 8000
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`${label}: ${element.innerText.slice(-300)}`)
    await frame()
  }
}

const viewport = () => element.querySelector<HTMLElement>('.scrollbar-quiet.overflow-y-auto')!
export const rowsOf = () => viewport().firstElementChild!.firstElementChild as HTMLElement
export const pinned = () => Math.abs(viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop) < 2
export const rowWith = (text: string) => [...element.querySelectorAll('p')].find((node) => node.textContent === text)?.closest<HTMLElement>('[data-message-seq], [aria-busy] > div') ?? undefined

// What `read` finds in the next frame as painted: a probe observed after the
// thread's own resize handling runs it last before the paint.
const probe = document.createElement('div')
probe.style.cssText = 'position:fixed;width:1px;height:1px'
document.body.append(probe)
export const inPaint = <T,>(read: () => T) => new Promise<T>((resolve) => requestAnimationFrame(() => {
  const observer = new ResizeObserver(() => {
    observer.disconnect()
    resolve(read())
  })
  observer.observe(probe)
}))
export const painted = (node: Element) => inPaint(() => node.getBoundingClientRect().top)

// Resolves with where a node comes to rest, after `frames` still frames.
export async function atRest(node: Element, frames: number, onFrame?: (top: number) => void) {
  let top = NaN
  for (let still = 0; still < frames; ) {
    const next = await painted(node)
    onFrame?.(next)
    still = next === top ? still + 1 : 0
    top = next
  }
  return top
}
