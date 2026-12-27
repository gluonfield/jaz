import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router'
import { useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SaveAsApp } from '@/components/apps/SaveAsApp'
import { FileReaderLinkProvider, MessageMarkdown } from '@/components/session/MessageMarkdown'
import { MarkdownArtifactContext } from '@/components/session/MarkdownArtifact'
import { sessionFilePath } from '@/lib/api/sessions'
import { buildAppSandboxDocument } from '@/lib/appBridge'
import { clientRuntime } from '@/lib/clientRuntime'
import { keys } from '@/lib/query/keys'
import { getThemePref, setThemePref } from '@/lib/theme'
import type { FileReference } from '@shared/fileReader'
import { openTabMenu, ReaderTab } from './reader-tab'

export async function exerciseMarkdownArtifacts() {
  const size = { width: innerWidth, height: innerHeight }
  const path = '/workspace/report.md'
  const record = 'https://crm.example.com/lightning/r/Account/1/view'
  const counter = (link: string) => `<!doctype html><html data-note="2 > 1"><head><style>body{margin:0;color:var(--color-ink);font-family:var(--font-sans)}#panel{height:200px;padding:12px}button{margin:4px;padding:12px;color:inherit;background:var(--color-surface);border:1px solid var(--color-border)}</style></head><body>
<div id="panel"><button id="advance">Advance</button><output>0</output><button id="ask">Ask Jaz</button><button id="record">Open record</button><button id="fail">Show error</button></div>
<script>
openLink('silent.txt');
let count = 0;
const report = () => requestAnimationFrame(() => {
  let isolated = false;
  try {
    parent.document.body;
  } catch {
    isolated = true;
  }
  const buttons = Object.fromEntries([...document.querySelectorAll('button')].map(button => {
    const rect = button.getBoundingClientRect();
    return [button.id, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }];
  }));
  parent.postMessage({ type: 'fixture:markdown-artifact', count, height: document.documentElement.offsetHeight, isolated, scheme: getComputedStyle(document.documentElement).colorScheme, csp: document.head.querySelector('meta[http-equiv]')?.httpEquiv.toLowerCase() === ['content', 'security', 'policy'].join('-'), buttons }, '*');
});
document.getElementById('advance').onclick = () => {
  document.querySelector('output').textContent = String(++count);
  document.getElementById('panel').style.height = count % 2 ? '360px' : '';
  report();
};
document.getElementById('ask').onclick = () => sendPrompt('Explain this comparison');
document.getElementById('record').onclick = () => openLink('${link}');
document.getElementById('fail').onclick = () => {
  throw new Error('Expected artifact error');
};
window.addEventListener('load', report);
window.addEventListener('resize', report);
report();
</script></body></html>`
  const content = '# Artifact report\n\n~~~jaz-artifact Route counter\n' + counter(record) + '\n~~~\n\n## Notes\n\nAn ordinary document with an interactive figure.'
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(keys.sessionFile('artifacts', path), { path, content, size: content.length, version: 'v1' })
  client.setQueryData(keys.health, { capabilities: { session_file_read: true } })
  client.setQueryData(keys.skills(), [])
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;inset:0;z-index:10;background:var(--color-bg);padding:16px;overflow:auto'
  document.body.append(host)
  const root = createRoot(host)
  const prompts: string[] = []
  let openFile!: (file: FileReference) => void
  let setActive!: (active: boolean) => void
  function View() {
    const [file, setFile] = useState<FileReference | null>(null)
    const [active, updateActive] = useState(true)
    useLayoutEffect(() => {
      setActive = updateActive
      openFile = setFile
    })
    return <QueryClientProvider client={client}>
      <MarkdownArtifactContext value={{ mode: 'source', onSendPrompt: (text) => prompts.push(text) }}>
        <FileReaderLinkProvider sessionId="artifacts" onOpen={setFile}>
          <MessageMarkdown text={path} />
          {file ? <div hidden={!active} data-artifact-reader className="h-[65vh] border border-border"><ReaderTab sessionId="artifacts" fileRef={file} visible={active} onOpenFile={setFile} onClose={() => setFile(null)} /></div> : null}
        </FileReaderLinkProvider>
      </MarkdownArtifactContext>
    </QueryClientProvider>
  }
  type Probe = { count: number; height: number; isolated: boolean; scheme: string; csp: boolean; buttons: Record<string, { x: number; y: number }> }
  let probe: Probe | undefined
  let target: { id: string; x: number; y: number } | undefined
  const frame = () => host.querySelector<HTMLIFrameElement>('[data-artifact-reader] iframe')
  const savedPage = document.createElement('iframe')
  savedPage.sandbox.add('allow-scripts')
  savedPage.hidden = true
  let bridgeReady = false
  const receive = (event: MessageEvent) => {
    if (event.source === savedPage.contentWindow && event.data === 'fixture:bridge-ready') bridgeReady = true
    if (event.source === frame()?.contentWindow && event.data?.type === 'fixture:markdown-artifact') probe = event.data
  }
  window.addEventListener('message', receive)
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!check()) {
      if (Date.now() > deadline) {
        await window.smoke.capture('markdown-artifact-failure')
        throw new Error('Markdown artifact check: ' + check.toString() + ' ' + JSON.stringify({ probe, frame: frame()?.getBoundingClientRect(), height: frame()?.style.height, target, hit: target && document.elementFromPoint(target.x, target.y)?.tagName }))
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const point = async (x: number, y: number) => {
    await window.smoke.pointer('mouseMove', x, y)
    await window.smoke.pointer('mouseDown', x, y)
    await window.smoke.pointer('mouseUp', x, y)
  }
  const button = async (id: string, autoSized = true) => {
    const current = frame()!
    if (autoSized) await until(() => current.clientHeight === probe?.height)
    current.scrollIntoView({ block: 'center', behavior: 'instant' })
    // Submit the resized, scrolled iframe to the compositor before routing input.
    await window.smoke.capture('markdown-artifact-input')
    const rect = current.getBoundingClientRect()
    const x = Math.round(rect.x + probe!.buttons[id].x)
    const y = Math.round(rect.y + probe!.buttons[id].y)
    target = { id, x, y }
    const hit = document.elementFromPoint(x, y)
    if (hit !== current) throw new Error('Markdown artifact target is obscured: ' + JSON.stringify({ id, x, y, rect, probe, hit: hit?.outerHTML.slice(0, 300) }))
    await point(x, y)
  }
  const originalFetch = window.fetch
  const theme = getThemePref()
  const closeBrowserTabs = clientRuntime.onOpenPreviewURL?.(() => {})
  try {
    const firstScript = `<html><head><script>
const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
if (policy?.content.includes("default-src 'none'") && jaz.version === 2 &&
    jaz.capabilities.includes('storage:personal') && jaz.allowedTools[0] === 'lookup<' + '/script>' &&
    typeof jaz.storage.list === 'function' && jaz.ai && jaz.tools && jaz.desktop) {
  parent.postMessage('fixture:bridge-ready', '*');
}
</script><body>Saved page</body></html>`
    savedPage.srcdoc = buildAppSandboxDocument('Saved page', firstScript, '', ['storage:personal'], ['lookup</script>'])
    host.append(savedPage)
    await until(() => bridgeReady)
    savedPage.remove()
    await window.smoke.resize(1000, 844)
    setThemePref('dark')
    root.render(<RouterContextProvider router={createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() })}><View /></RouterContextProvider>)
    await until(() => Boolean(host.querySelector('.markdown-document-card button')))
    if (host.querySelector('iframe') || !host.textContent?.includes('Route counter · Interactive widget')) throw new Error('Compact preview executed its artifact')
    const open = host.querySelector('.markdown-document-card button')!.getBoundingClientRect()
    await point(Math.round(open.x + open.width / 2), Math.round(open.y + open.height / 2))
    await until(() => probe?.scheme === 'dark')
    if (!probe?.isolated || !probe.csp || frame()?.getAttribute('sandbox') !== 'allow-scripts allow-forms' || frame()?.getAttribute('referrerpolicy') !== 'no-referrer') throw new Error('Embedded artifact lost the existing sandbox boundary')
    window.dispatchEvent(new MessageEvent('message', { source: window, data: { type: 'jaz:artifact-send-prompt', text: 'Forged prompt' } }))
    const errors: string[] = []
    const onError = (event: ErrorEvent) => errors.push(event.message)
    window.addEventListener('error', onError)
    for (const fields of [{ text: 1 }, { text: 'Malformed attachments', files: {} }]) {
      window.dispatchEvent(new MessageEvent('message', { source: frame()!.contentWindow, data: { type: 'jaz:artifact-send-prompt', ...fields } }))
    }
    window.removeEventListener('error', onError)
    if (errors.length || prompts.length) throw new Error('Invalid frame messages must be ignored: ' + errors.join())
    await button('advance')
    await until(() => probe?.count === 1 && parseInt(frame()?.style.height ?? '') >= 360)
    // Runaway heights cap at 5000px and <= 8px teardown collapses are ignored.
    window.dispatchEvent(new MessageEvent('message', { source: frame()!.contentWindow, data: { type: 'jaz:artifact-height', height: 4 } }))
    await new Promise((resolve) => setTimeout(resolve, 220))
    if (parseInt(frame()?.style.height ?? '') < 360) throw new Error('A <= 8px teardown collapse shrank the artifact frame: ' + frame()?.style.height)
    window.dispatchEvent(new MessageEvent('message', { source: frame()!.contentWindow, data: { type: 'jaz:artifact-height', height: 9000 } }))
    await until(() => parseInt(frame()?.style.height ?? '') === 5000)
    window.dispatchEvent(new MessageEvent('message', { source: frame()!.contentWindow, data: { type: 'jaz:artifact-height', height: probe!.height } }))
    await until(() => parseInt(frame()?.style.height ?? '') === probe!.height)
    await button('advance')
    await until(() => probe?.count === 2 && parseInt(frame()?.style.height ?? '') < 360)
    await button('record')
    let tabs: string[] = []
    await until(() => {
      void window.smoke.tabURLs().then((urls) => { tabs = urls })
      return tabs.includes(record)
    })
    if ((await window.smoke.openedURLs()).includes(record)) throw new Error('A web link in an artifact left for the external browser')
    await button('ask')
    await until(() => prompts.length === 1)
    if (prompts[0] !== 'Explain this comparison') throw new Error('Artifact prompt bypassed the provided host callback')
    probe = undefined
    setThemePref('light')
    await until(() => probe?.scheme === 'light')
    await window.smoke.capture('markdown-artifact-reader')
    setActive(false)
    await until(() => !frame())
    probe = undefined
    setActive(true)
    await until(() => probe?.scheme === 'light')
    await button('fail')
    await until(() => host.textContent?.includes('Expected artifact error') === true)
    const html = '/workspace/report.html'
    const empty = '/workspace/empty.htm'
    const svg = '/workspace/chart.svg'
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="12"><rect width="40" height="12"/></svg>'
    const pages = new Map([
      [sessionFilePath('artifacts', html), counter('chart.svg')],
      [sessionFilePath('artifacts', empty), '   '],
    ])
    const saves: Record<string, unknown>[] = []
    let finishSave: (() => void) | undefined
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href)
      const page = pages.get(url.pathname + url.search)
      if (page !== undefined) return new Response(page, { headers: { 'Content-Type': 'application/octet-stream' } })
      if (url.pathname !== '/v1/apps') return originalFetch(input, init)
      if (init?.method !== 'POST') return Response.json({ apps: [] })
      const app = { ...JSON.parse(String(init.body)), id: 'saved', status: 'active' }
      saves.push(app)
      if (app.source_thread_id === 'first') await new Promise<void>((resolve) => { finishSave = resolve })
      return Response.json({ app })
    }
    client.setQueryData(keys.sessionFile('artifacts', svg), { path: svg, content: drawing })
    probe = undefined
    openFile({ path: html })
    await until(() => probe?.isolated === true && probe.csp)
    const local = frame()!
    if (local.contentDocument || local.sandbox.contains('allow-same-origin') || local.referrerPolicy !== 'no-referrer') throw new Error('Local page is not isolated')
    await button('record', false)
    await until(() => host.querySelector<HTMLImageElement>('img[alt="/workspace/chart.svg"]')?.naturalWidth === 40)
    if (frame()) throw new Error('Local SVG did not open as a passive image')
    await openTabMenu(host)
    const save = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find(item => item.textContent === 'Save as artifact')
    await until(() => Boolean(save()))
    save()!.click()
    await until(() => saves.length > 0)
    const [saved] = saves
    if (saves.length !== 1 || saved.entry !== 'index.svg' || saved.source_key !== svg || saved.source_thread_id !== 'artifacts' || saved.html !== drawing) throw new Error('Saved SVG differs from its preview')

    await until(() => client.isMutating() === 0)
    openFile({ path: empty })
    await until(() => host.querySelector('[role="tab"]')?.getAttribute('title') === empty && Boolean(frame()))
    if (!(await openTabMenu(host)).textContent?.includes('Download file')) throw new Error('A blank page lost its download action')
    if (save()) throw new Error('A blank page offered an unusable artifact save')

    const opened: string[] = []
    const source = { sourceKey: 'widget', bundle: () => ({ title: 'Chart', kind: 'artifact' as const, html: drawing }) }
    const chat = (id: string) => root.render(<QueryClientProvider client={client}>
      <SaveAsApp key={id} threadId={id} source={source} onSaved={() => opened.push(id)} />
    </QueryClientProvider>)
    const bookmark = () => host.querySelector<HTMLButtonElement>('[aria-label="Save as artifact"]')
    chat('first')
    await until(() => Boolean(bookmark()))
    const first = bookmark()!
    first.click()
    await until(() => !!finishSave)
    chat('second')
    await until(() => !first.isConnected)
    finishSave!()
    await until(() => client.isMutating() === 0)
    if (opened.length) throw new Error('A late widget save opened a panel after switching threads')
    bookmark()!.click()
    bookmark()!.click()
    await until(() => opened.length > 0 && client.isMutating() === 0)
    if (opened.join() !== 'second' || saves.map(app => app.source_thread_id).join() !== 'artifacts,first,second') throw new Error('A widget must save and open exactly once in the active thread')
  } finally {
    window.fetch = originalFetch
    root.unmount()
    host.remove()
    client.clear()
    window.removeEventListener('message', receive)
    closeBrowserTabs?.()
    setThemePref(theme)
    await window.smoke.resize(size.width, size.height)
  }
}
