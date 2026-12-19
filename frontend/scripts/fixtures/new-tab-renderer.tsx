import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { NewTabPage } from '@/components/session/NewTabPage'
import { SidePanel } from '@/components/session/SidePanel'
import { SidePanelStateProvider, useSidePanelState } from '@/components/session/SidePanelState'
import { appsQuery, type JazApp } from '@/lib/api/apps'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import type { ChatMessage, MCPEntrypoint, Session } from '@/lib/api/types'

// The real side panel of a thread, open on no tabs, whose conversation links a
// document, with one thread app and eight saved artifacts.
const session = { id: 'thread', runtime_ref: { cwd: '/work' } } as Session
const messages = [{ role: 'assistant', content: 'Draft: [Policy tracker](<docs/Policy tracker.md>)' }] as ChatMessage[]
const artifacts = Array.from({ length: 8 }, (_, index) => ({ id: `artifact-${index + 1}`, title: `Artifact ${index + 1}`, status: 'active', updated_at: `2026-12-0${index + 1}T00:00:00Z` }) as JazApp)
const entrypoints: MCPEntrypoint[] = [{ server_id: 'crm', tool: 'show', type: 'thread', title: 'Pipeline' }, { server_id: 'pdf', tool: 'view', type: 'file', title: 'PDF viewer' }]

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
client.setQueryData(appsQuery({ scope: 'mine', sourceThreadId: session.id }).queryKey, [])
client.setQueryData(appsQuery({ scope: 'all' }).queryKey, artifacts)
client.setQueryData(mcpEntrypointsQuery.queryKey, entrypoints)

function Panel() {
  const panel = useSidePanelState(session.id, { sideChatAvailable: true, startOpen: true, followBrowser: false })
  const { mode, toggleMode } = panel
  useEffect(() => {
    if (mode !== 'tabs') toggleMode('tabs')
  }, [mode, toggleMode])
  return (
    <div className="h-screen bg-surface">
      <SidePanel
        session={session}
        panel={panel}
        canvas={() => null}
        newTab={<NewTabPage session={session} messages={messages} events={[]} readCanvas={false} working={false} onAdd={panel.addTab} onOpenFile={panel.openFile} onOpenURL={panel.openPreview} />}
        subagents={[]}
        spawnedThreads={[]}
        working={false}
        asking={false}
        sideChatEvents={[]}
        onSend={async () => {}}
        onSendSideChat={async () => {}}
      />
    </div>
  )
}

createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(
  <QueryClientProvider client={client}>
    <SidePanelStateProvider>
      <BrowserWorkspace>
        <Panel />
      </BrowserWorkspace>
    </SidePanelStateProvider>
  </QueryClientProvider>,
)

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const search = () => document.querySelector<HTMLInputElement>('[role=combobox]')
// What a screen reader announces: the text a person reads, without decorative icons.
const name = (element: Element) => {
  const copy = element.cloneNode(true) as Element
  copy.querySelectorAll('[aria-hidden=true]').forEach((hidden) => hidden.remove())
  return copy.textContent
}
const tabs = () => [...document.querySelectorAll('[role=tab]')].map(name)
const options = () => [...document.querySelectorAll('[role=option]')].map(name)
const selected = () => {
  const option = document.querySelector('[role=option][aria-selected=true]')
  return option ? name(option) : null
}
const type = (value: string) => {
  const field = search()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
  field?.dispatchEvent(new Event('input', { bubbles: true }))
}
const press = async (key: string, times = 1) => {
  for (let index = 0; index < times; index++) {
    search()?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await frame()
  }
}
const add = async () => {
  document.querySelector<HTMLButtonElement>('button[aria-label="New tab"]')?.click()
  await frame()
  await frame()
}

// Opens tabs from the empty panel and from New tabs by URL, by keyboard and
// by search, then closes every tab, recording what the person sees.
Object.assign(window, {
  scenario: async () => {
    while (!search()) await frame()
    const empty = { tabs: tabs(), options: options(), focused: document.activeElement === search() }
    await add()
    const added = { tabs: tabs(), focused: document.activeElement === search() && Boolean(search()?.closest('#panel-body-new')) }
    type('example.com/pricing')
    const address = selected()
    await press('Enter')
    const opened = tabs()
    await add()
    await add()
    const reused = tabs()
    await press('ArrowDown', 4)
    const down = selected()
    await press('ArrowUp')
    const up = selected()
    type('artifact 1')
    const found = { selected: selected(), options: options() }
    type('/work/a b.html')
    const file = options()
    await press('Escape')
    const cleared = { value: search()?.value, selected: selected(), options: options().length }
    await press('ArrowUp')
    const wrapped = [selected()]
    await press('ArrowDown')
    wrapped.push(selected())
    await press('ArrowDown', 3)
    await press('Enter')
    const picked = tabs()
    await add()
    type('  sheet metal & 2026  ')
    const query = options()
    await press('Enter')
    const searched = tabs()
    await add()
    type('artifact 1')
    await press('ArrowDown')
    await press('Enter')
    const artifact = tabs().at(-1)
    for (let close = document.querySelector<HTMLButtonElement>('[role=tablist] button[aria-label^="Close"]'); close; close = document.querySelector('[role=tablist] button[aria-label^="Close"]')) {
      close.click()
      await frame()
    }
    const closed = { tabs: tabs(), options: options().slice(0, 4) }
    return { empty, added, address, opened, reused, down, up, found, file, cleared, wrapped, picked, query, searched, artifact, closed }
  },
})
