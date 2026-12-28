import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router'
import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanel } from '@/components/session/SidePanel'
import { SidePanelCard } from '@/components/session/SidePanelDrawer'
import { SidePanelStateProvider, useSidePanelState } from '@/components/session/SidePanelState'
import { appDetailQuery, appsQuery, type JazApp } from '@/lib/api/apps'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { sessionFileKey, sessionFileQuery } from '@/lib/api/sessions'
import type { Session } from '@/lib/api/types'
import { clientRuntime } from '@/lib/clientRuntime'
import { installKeyboardFocus } from '@/lib/dom/keyboardFocus'
import { setModelViewerConnected } from '@/lib/modelViewer'
import type { SidePanelTab } from '@/lib/sidePanelTabs'

// The real side panel of a local thread on its desktop card, on a desktop that
// can show files in their folder, with a source file, an editable document, a
// note and an artifact to open. The backend refuses every write but the
// artifact's ticket, so saves fail and the requests are recorded.
const session = { id: 'thread', runtime_ref: { cwd: '/work' } } as Session
const code = '/work/src/main.go'
const plan = '/work/docs/Plan.md'
const notes = '/work/notes.txt'
const model = '/work/bracket.step'
const preview = 'docs/preview.html'
let html = ''
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
client.setQueryData(sessionFileQuery(session.id, code).queryKey, { path: code, content: 'package main\n\nfunc main() {}\n', size: 30 })
client.setQueryData(sessionFileQuery(session.id, plan).queryKey, { path: plan, content: '# Launch plan\n\nShip on Friday.\n', size: 31, version: 'v1' })
client.setQueryData(sessionFileQuery(session.id, notes).queryKey, { path: notes, content: 'Ship on Friday.\n', size: 16 })
client.setQueryData(sessionFileQuery(session.id, model).queryKey, { path: model, content: 'ISO-10303-21;\n', size: 14 })
client.setQueryData(appsQuery({ scope: 'mine', sourceThreadId: session.id }).queryKey, [])
client.setQueryData(mcpEntrypointsQuery.queryKey, [])
const artifact = { id: 'pricing', title: 'Pricing', kind: 'app', entry_path: 'index.html' } as JazApp
client.setQueryData(appDetailQuery(artifact.id).queryKey, artifact)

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
  if (url.pathname.endsWith('/file') && url.searchParams.get('path') === preview && url.searchParams.get('raw') === '1') return new Response(html, { headers: { ETag: `"${html.length}"` } })
  if (url.pathname === `/v1/apps/${artifact.id}/ticket`) return Response.json({ app_id: artifact.id, ticket: 'ticket', entry_path: artifact.entry_path })
  if (url.pathname === `/app-content/${artifact.id}/${artifact.entry_path}`) return new Response('<input aria-label="Seats">')
  return new Response('{}', { status: 500 })
}
// Discarding edits is refused until a scenario allows it.
let asked = 0
let discard = false
window.confirm = () => {
  asked += 1
  return discard
}
// Stands in for the preload, holding what the app answers to Command-W.
let closeShortcut: (() => boolean) | undefined
clientRuntime.onCloseShortcut = (handler) => {
  closeShortcut = handler
  return () => {
    closeShortcut = undefined
  }
}
installKeyboardFocus()

let panel: ReturnType<typeof useSidePanelState> | undefined
function Panel() {
  const state = useSidePanelState(session.id, { startOpen: true, followBrowser: false })
  useEffect(() => {
    panel = state
  })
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
// The app, on the thread or on a page without one.
const app = (thread: boolean) => (
  <QueryClientProvider client={client}>
    <RouterContextProvider router={router}>
      <SidePanelStateProvider>
        <BrowserWorkspace>
          {thread ? <Panel /> : null}
        </BrowserWorkspace>
      </SidePanelStateProvider>
    </RouterContextProvider>
  </QueryClientProvider>
)
const root = createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div')))
root.render(app(true))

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

// What Command-W leaves: the showing tab, how many are open, whether the panel
// is, and how often a document asked before discarding edits.
const label = (tab?: SidePanelTab) => tab?.kind === 'file' ? tab.file?.path.split('/').pop() : tab?.kind
const left = () => ({ showing: label(panel!.activeTab) ?? null, tabs: panel!.tabs.length, open: panel!.open, asked })
// Where keyboard focus sits in a tab a person works inside.
const inside: Partial<Record<SidePanelTab['kind'], string>> = { terminal: 'textarea', 'published-app': 'iframe' }
const closing = {
  left,
  // Opens a tab of every kind, with the Markdown document showing and edited
  // and its save refused.
  open: async () => {
    await until(() => panel)
    for (const path of [plan, '/work/spec.pdf', '/work/deck.pptx', '/work/costs.xlsx', '/work/brief.docx', code]) panel!.openFile(path)
    panel!.addTab('terminal')
    panel!.openDiff('/work')
    panel!.addTab({ server_id: 'charts', tool: 'draw', title: 'Chart' })
    panel!.openPublishedApp({ id: artifact.id, title: artifact.title })
    panel!.addTab('preview')
    panel!.addTab('new')
    panel!.selectTab(`file:${plan}`)
    await until(() => body(`file:${plan}`)?.querySelector('.document-editor [contenteditable=true] p'))
    const editor = body(`file:${plan}`).querySelector<HTMLElement>('.document-editor [contenteditable=true]')!
    editor.focus()
    document.getSelection()?.selectAllChildren(editor.querySelector('p')!)
    document.getSelection()?.collapseToEnd()
    document.execCommand('insertText', false, ' Then rest.')
    return panel!.tabs.map(label)
  },
  // Puts keyboard focus inside the showing tab and names what holds it.
  focus: async () => {
    const { id, kind } = panel!.activeTab!
    const target = inside[kind]
    if (target) {
      await until(() => body(id).querySelector(target))
      body(id).querySelector<HTMLElement>(target)!.focus()
    }
    return body(id).contains(document.activeElement) ? document.activeElement!.tagName.toLowerCase() : null
  },
  // Waits half a second at most for a press to change what is left, then for
  // what is left to hold still.
  settle: async (before: ReturnType<typeof left>) => {
    const seen = () => JSON.stringify(left())
    for (let frames = 0; frames < 30 && seen() === JSON.stringify(before); frames++) await frame()
    let last = seen()
    for (let still = 0; still < 3;) {
      await frame()
      const now = seen()
      still = now === last ? still + 1 : 0
      last = now
    }
    return left()
  },
  dialog: (open: boolean) => {
    if (open) document.body.insertAdjacentHTML('beforeend', '<div id="dialog" role="dialog" aria-modal="true"></div>')
    else document.getElementById('dialog')!.remove()
  },
  discard: () => {
    discard = true
  },
  // Opens the note and shows the panel's overview over it.
  overview: async () => {
    panel!.openFile(notes)
    panel!.toggleMode('overview')
    await until(() => panel!.open && panel!.mode === 'overview')
  },
  // Leaves the thread for a page without one while its note shows in the panel.
  leave: async () => {
    panel!.selectTab(`file:${notes}`)
    await until(() => panel!.open && panel!.mode === 'tabs')
    root.render(app(false))
    await until(() => !document.querySelector('[role=tabpanel]'))
  },
}

// What a STEP model's tab shows while the 3D model viewer is connected, once
// it is disconnected, and once it is connected again.
const models = async () => {
  await until(() => panel)
  panel!.openFile(model)
  const shows = async (connected: boolean) => {
    setModelViewerConnected(connected)
    const viewer = '[role="region"][aria-label="3D model"]'
    await until(() => body(`file:${model}`)?.querySelector(connected ? viewer : '[data-file-line]'))
    const tab = body(`file:${model}`)
    return { viewer: !!tab.querySelector(viewer), text: tab.querySelector('[data-file-line] td + td')?.textContent ?? null }
  }
  return { connected: await shows(true), disconnected: await shows(false), reconnected: await shows(true) }
}

const videos = async () => {
  await until(() => panel)
  const sources = ['/work/Demo clip.MP4', '/work/demo.webm', '/work/demo.mov'].map((path) => {
    flushSync(() => panel!.openFile(path))
    const player = body(`file:${path}`).querySelector('video[controls]')
    return player?.getAttribute('src')
  })
  await frame()
  return { sources, reads: requests.filter(({ path }) => path.endsWith('/file')) }
}

const htmlPage = async () => {
  await until(() => panel)
  html = `\ufeff<!--${'x'.repeat(3 * 1024 * 1024)}--><!doctype html><script type="module">
    addEventListener('securitypolicyviolation', event => {
      parent.postMessage({
        inHead: Boolean(document.head.querySelector('script[type=module]')),
        blocked: event.effectiveDirective, opaqueURL: location.href.startsWith('blob:null/'),
        referrer: document.referrer, bridge: typeof openLink, assets: typeof window.jaz?.resolveAsset
      }, '*')
    })
    const base = document.createElement('base')
    base.href = 'https://example.invalid/'
    document.head.append(base)
  </script>`
  let loaded
  let replaced = false
  const frame = () => body(`file:${preview}`)?.querySelector('iframe')
  window.addEventListener('message', (event) => {
    if (event.source !== frame()?.contentWindow) return
    if (event.data?.blocked) loaded = event.data
    if (event.data === 'updated') replaced = true
  })
  panel!.openFile(preview)
  await until(() => loaded)
  const first = frame()!
  const isolated = first.contentDocument === null
  const refresh = () => client.invalidateQueries({ queryKey: sessionFileKey(session.id, preview) })
  await refresh()
  await openMenu(preview)
  await choose('Save as artifact')
  await until(() => writes().length)
  const saved = JSON.parse(writes()[0].body)
  const original = saved.html === html.trimStart() && saved.source_key === '/work/docs/preview.html'
  const retained = frame() === first
  html = `<script>parent.postMessage('updated', '*')</script>`
  await refresh()
  await until(() => replaced)
  return { loaded, retained, isolated, sandbox: first.sandbox.value, saved: original, replaced: frame() !== first }
}

// Opens a source file and an editable document, reading what each shows around
// its content and what each tab's menu offers, then saves an unsaved edit as an
// artifact from the menu and recovers from the failed save.
Object.assign(window, {
  showTabs,
  closing,
  models,
  videos,
  htmlPage,
  closeShortcut: () => closeShortcut!(),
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
