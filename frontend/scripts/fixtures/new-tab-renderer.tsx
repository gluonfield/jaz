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
  if (option !== document.getElementById(search()?.getAttribute('aria-activedescendant') ?? '')) throw new Error('The highlighted choice is not the one announced')
  return option ? name(option) : null
}
const type = (value: string) => {
  const field = search()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
  field?.dispatchEvent(new Event('input', { bubbles: true }))
}
// The icon the field settles on, and whether it crossed with the one before it.
const icons = () => [...search()?.previousElementSibling?.querySelectorAll('svg') ?? []]
const icon = async () => {
  await frame()
  const swapped = icons().length > 1
  while (icons().length > 1) await frame()
  const [settled] = icons()
  const kind = settled?.querySelector('[fill="#4285F4"]') ? 'google' : settled?.classList[1].replace('lucide-', '')
  return swapped ? `${kind}, swapped in` : kind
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
    const empty = { tabs: tabs(), options: options(), focused: document.activeElement === search(), icon: await icon() }
    await add()
    const added = { tabs: tabs(), focused: document.activeElement === search() && Boolean(search()?.closest('#panel-body-new')) }
    type('example.com/pricing')
    const website = { options: options(), icon: await icon() }
    await press('Enter')
    const opened = tabs()
    await add()
    await add()
    const reused = tabs()
    await press('ArrowDown', 4)
    const down = selected()
    await press('ArrowUp')
    const up = selected()
    type('artifact')
    const typing = await icon()
    type('artifact 1')
    const matched = { options: options(), selected: selected(), icon: [typing, await icon()] }
    type('/work/a b.html')
    const file = { options: options(), icon: await icon() }
    await press('Escape')
    const cleared = { value: search()?.value, selected: selected(), options: options().length, icon: await icon() }
    await press('ArrowUp')
    const around = [selected()]
    await press('ArrowDown')
    around.push(selected())
    await press('ArrowDown')
    around.push(selected())
    await press('ArrowDown', 3)
    await press('Enter')
    const picked = tabs()
    // Enter on typed text, then on a match below it, then back on the text.
    await add()
    type('  sheet metal & 2026  ')
    const unmatched = { options: options(), expanded: search()?.getAttribute('aria-expanded') }
    await press('Enter')
    const entered = [tabs().at(-1)]
    for (const [text, keys] of [['/work/a b.html', []], ['artifact 1', ['ArrowDown']], ['terminal', ['ArrowDown', 'ArrowUp']]] as const) {
      await add()
      type(text)
      for (const key of keys) await press(key)
      await press('Enter')
      entered.push(tabs().at(-1))
    }
    for (let close = document.querySelector<HTMLButtonElement>('[role=tablist] button[aria-label^="Close"]'); close; close = document.querySelector('[role=tablist] button[aria-label^="Close"]')) {
      close.click()
      await frame()
    }
    const closed = { tabs: tabs(), options: options().slice(0, 4) }
    return { empty, added, website, opened, reused, down, up, matched, file, cleared, around, picked, unmatched, entered, closed }
  },
})
