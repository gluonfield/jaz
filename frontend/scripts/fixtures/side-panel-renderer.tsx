import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router'
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanel } from '@/components/session/SidePanel'
import { SidePanelCard } from '@/components/session/SidePanelDrawer'
import { SidePanelStateProvider, useSidePanelState } from '@/components/session/SidePanelState'
import { appsQuery } from '@/lib/api/apps'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { sessionFileQuery } from '@/lib/api/sessions'
import type { Session } from '@/lib/api/types'
import { installKeyboardFocus } from '@/lib/dom/keyboardFocus'

// The real side panel of a local thread on its desktop card, on a desktop that
// can show files in their folder, with a source file, an editable document and
// a note to open. The backend refuses every write, so saves fail and the
// requests are recorded.
const session = { id: 'thread', runtime_ref: { cwd: '/work' } } as Session
const code = '/work/src/main.go'
const plan = '/work/docs/Plan.md'
const notes = '/work/notes.txt'
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
client.setQueryData(sessionFileQuery(session.id, code).queryKey, { path: code, content: 'package main\n\nfunc main() {}\n', size: 30 })
client.setQueryData(sessionFileQuery(session.id, plan).queryKey, { path: plan, content: '# Launch plan\n\nShip on Friday.\n', size: 31, version: 'v1' })
client.setQueryData(sessionFileQuery(session.id, notes).queryKey, { path: notes, content: 'Ship on Friday.\n', size: 16 })
client.setQueryData(appsQuery({ scope: 'mine', sourceThreadId: session.id }).queryKey, [])
client.setQueryData(mcpEntrypointsQuery.queryKey, [])

const revealed: string[] = []
let revealChecked = false
window.jaz = { fileActions: {
  canReveal: async () => {
    revealChecked = true
    return true
  },
  reveal: async (_backend: string, _thread: string, path: string) => {
    revealed.push(path)
  },
} } as unknown as Window['jaz']
const requests: { method: string; path: string; body: string }[] = []
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  requests.push({ method: init?.method ?? 'GET', path: url.pathname, body: typeof init?.body === 'string' ? init.body : '' })
  return new Response('{}', { status: 500 })
}
window.confirm = () => false
installKeyboardFocus()

let panel: ReturnType<typeof useSidePanelState> | undefined
function Panel() {
  const state = useSidePanelState(session.id, { startOpen: true, followBrowser: false })
  const { mode, toggleMode } = state
  useEffect(() => {
    panel = state
  })
  useEffect(() => {
    if (mode !== 'tabs') toggleMode('tabs')
  }, [mode, toggleMode])
  return (
    <div className="h-screen">
      <SidePanelCard open>
        <SidePanel
          session={session}
          panel={state}
          canvas={() => null}
          newTab={null}
          subagents={[]}
          spawnedThreads={[]}
          working={false}
          asking={false}
          sideChatEvents={[]}
          onSend={async () => {}}
          onSendSideChat={async () => {}}
        />
      </SidePanelCard>
    </div>
  )
}

const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() })
createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(
  <QueryClientProvider client={client}>
    <RouterContextProvider router={router}>
      <SidePanelStateProvider>
        <BrowserWorkspace>
          <Panel />
        </BrowserWorkspace>
      </SidePanelStateProvider>
    </RouterContextProvider>
  </QueryClientProvider>,
)

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const until = async (ready: () => unknown) => {
  for (let tries = 0; !ready(); tries++) {
    if (tries > 300) throw new Error(`Timed out waiting for ${ready}`)
    await frame()
  }
}
// What a person reads, without decorative icons.
const name = (element: Element) => {
  const copy = element.cloneNode(true) as Element
  copy.querySelectorAll('[aria-hidden=true]').forEach((hidden) => hidden.remove())
  return copy.textContent?.trim()
}
const body = (id: string) => document.getElementById(`panel-body-${id}`)!
// The controls a tab's body shows around its file, leaving out the document
// itself and its formatting toolbar.
const chrome = (id: string) => [...body(id).querySelectorAll('button, input, header')]
  .filter((element) => !element.closest('.document-editor, [role=toolbar], [data-file-line]'))
  .map((element) => element.getAttribute('aria-label') ?? (name(element) || element.getAttribute('placeholder') || element.tagName.toLowerCase()))
const menuRows = () => [...document.querySelectorAll('[role=menu][aria-label="Tab actions"] [role=menuitem]')].map(name)
const openMenu = async (path: string) => {
  const tab = document.querySelector(`[data-tab-id="file:${path}"]`)!
  const box = tab.getBoundingClientRect()
  tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 8, clientY: box.bottom }))
  await until(() => menuRows().length)
  return menuRows()
}
const choose = async (label: string) => {
  const row = [...document.querySelectorAll<HTMLButtonElement>('[role=menu] [role=menuitem]')].find((element) => name(element) === label)
  if (!row) throw new Error(`No ${label} row`)
  row.click()
  await until(() => !menuRows().length)
}
const writes = () => requests.filter((request) => request.method !== 'GET')

// Opens the document, the source file and the note, with the source file showing.
const showTabs = async () => {
  await until(() => panel)
  for (const path of [plan, code, notes]) panel!.openFile(path)
  panel!.selectTab(`file:${code}`)
  await until(() => document.getElementById(`panel-tab-file:${code}`)?.getAttribute('aria-selected') === 'true')
  await frame()
  return true
}

// Opens a source file and an editable document, reading what each shows around
// its content and what each tab's menu offers, then saves an unsaved edit as an
// artifact from the menu and recovers from the failed save.
Object.assign(window, {
  showTabs,
  scenario: async () => {
    await until(() => panel)
    panel!.addTab('file')
    await until(() => body('file')?.querySelector('input'))
    const empty = chrome('file')

    panel!.openFile(code)
    await until(() => body(`file:${code}`)?.querySelector('[data-file-line]') && revealChecked)
    await frame()
    const source = {
      chrome: chrome(`file:${code}`),
      title: document.getElementById(`panel-tab-file:${code}`)?.title,
      menu: await openMenu(code),
    }
    await choose('Open folder')
    source.menu.push(`revealed ${revealed.join()}`)

    panel!.openFile(plan)
    await until(() => body(`file:${plan}`)?.querySelector('.document-editor h1'))
    await frame()
    const document_ = { chrome: chrome(`file:${plan}`), menu: await openMenu(plan) }
    await choose('Close')
    await until(() => !body(`file:${plan}`))
    panel!.openFile(plan)
    await until(() => body(`file:${plan}`)?.querySelector('.document-editor h1'))
    const editor = body(`file:${plan}`).querySelector<HTMLElement>('.document-editor [contenteditable=true]')!
    editor.focus()
    document.getSelection()?.selectAllChildren(editor.querySelector('p')!)
    document.getSelection()?.collapseToEnd()
    document.execCommand('insertText', false, ' Then rest.')
    await openMenu(plan)
    await choose('Save as artifact')
    await until(() => requests.some((request) => request.method === 'POST'))
    const saved = JSON.parse(requests.find((request) => request.method === 'POST')!.body) as { kind: string; markdown: string; source_key: string }
    editor.blur()
    await until(() => [...body(`file:${plan}`).querySelectorAll('button')].some((button) => name(button) === 'Retry'))
    const failed = { text: body(`file:${plan}`).querySelector('[role=alert]')?.textContent, chrome: chrome(`file:${plan}`) }
    const attempts = writes().length
    ;[...body(`file:${plan}`).querySelectorAll<HTMLButtonElement>('button')].find((button) => name(button) === 'Retry')!.click()
    await until(() => writes().length > attempts)
    return {
      empty,
      source,
      document: document_,
      saved: { kind: saved.kind, markdown: saved.markdown, source: saved.source_key },
      failed: { ...failed, retried: writes().at(-1)?.method },
    }
  },
})
