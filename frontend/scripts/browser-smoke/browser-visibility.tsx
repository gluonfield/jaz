import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanel } from '@/components/session/SidePanel'
import { SidePanelDrawer } from '@/components/session/SidePanelDrawer'
import { SidePanelStateProvider, useSidePanelState } from '@/components/session/SidePanelState'
import { isPreviewWebviewPending, type PreviewWebviewElement } from '@/components/session/previewWebview'
import { apiBaseUrl, setApiBaseUrl } from '@/lib/api/client'
import { connectRemote, disconnectBackend } from '@/lib/connection'
import type { Session } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

export async function exerciseBrowserVisibility(): Promise<void> {
  const backend = await window.smoke.backend()
  const primary = (await (await fetch(`${backend}/v1/threads/tabs`)).json()).id as string
  const background = (await (await fetch(`${backend}/v1/threads/browser-background`)).json()).id as string
  const originalURL = apiBaseUrl()
  const Socket = window.WebSocket
  const unexpected: string[] = []
  const controls: WebSocket[] = []
  window.WebSocket = class extends Socket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      const path = new URL(url).pathname
      if (path.endsWith('/cloud-only/browser')) unexpected.push(path)
      if (path.endsWith(`/${primary}/browser`)) controls.push(this)
    }
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(keys.browserSettings, { enabled: true })
  client.setQueryData(keys.mcpApps, [])
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:0;z-index:1;background:var(--color-bg)'
  document.body.append(element)
  let root = createRoot(element)
  const noop = async () => {}
  let panel: ReturnType<typeof useSidePanelState>
  let followBrowser = true
  function Chat({ id }: { id: string }) {
    const state = useSidePanelState(id, { followBrowser })
    useLayoutEffect(() => {
      panel = state
    })
    const session: Session = { id, slug: id, status: 'idle', runtime: 'acp', created_at: '', updated_at: '', last_attention_at: '' }
    return <div ref={state.containerRef} data-visibility-chat={id} className="flex h-full flex-col">
      <header className="h-[52px] shrink-0">{id}</header>
      <div className="relative flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">Conversation</div>
        <SidePanelDrawer panel={state} isMobile={false}>
          <SidePanel session={session} panel={state} subagents={[]} spawnedThreads={[]} working={false} sideChatAvailable={false} sideChatEvents={[]} onSend={noop} onSendSideChat={noop} overview={<div>Overview</div>} />
        </SidePanelDrawer>
      </div>
    </div>
  }
  const rootRoute = createRootRoute({ component: () => <BrowserWorkspace><SidePanelStateProvider><Outlet /></SidePanelStateProvider></BrowserWorkspace> })
  const chatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/$id',
    component: () => {
      const { id } = chatRoute.useParams()
      return <Chat key={id} id={id} />
    },
  })
  const router = createRouter({ routeTree: rootRoute.addChildren([chatRoute]), history: createMemoryHistory({ initialEntries: ['/' + primary] }) })
  const action = async (id: string, input: { action: string; url?: string; code?: string }) => {
    const endpoint = input.action === 'script' ? `/exercise-script/${id}` : `/v1/sessions/${id}/browser`
    const response = await fetch(backend + endpoint, { method: 'POST', body: JSON.stringify(input) })
    if (!response.ok) {
      throw new Error(await response.text())
    }
    return response.json()
  }
  const currentChat = () => element.querySelector<HTMLElement>('[data-visibility-chat]')?.dataset.visibilityChat
  const shown = (id: string) => {
    const host = document.querySelector<HTMLElement>(`[data-browser-session="${id}"]`)
    return currentChat() === id && panel?.open && panel.mode === 'tabs' && panel.activeTab?.id === id && host && !host.inert && host.getBoundingClientRect().width > 240
  }
  const view = (id: string) => document.querySelector<PreviewWebviewElement>(`[data-browser-session="${id}"] webview`)
  const closePage = async (id: string) => {
    const page = view(id)!
    const contents = page.getWebContentsId()
    await page.executeJavaScript('setTimeout(() => window.close(), 0)')
    await until(async () => !await window.smoke.browserExists(contents))
  }
  const pageURL = (id: string) => {
    try {
      return view(id)?.getURL()
    } catch (error) {
      if (!isPreviewWebviewPending(error)) throw error
    }
  }
  try {
    const error = await connectRemote(backend + '#key=browser-smoke-credential')
    if (error) throw new Error('Could not connect the browser visibility fixture: ' + error)
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    await until(async () => (await fetch(`${backend}/v1/sessions/${primary}/browser`, { method: 'POST', body: '{"action":"status"}' })).ok)
    if (panel!.open || view(primary)) {
      throw new Error('Browser fixture did not start closed')
    }
    await router.navigate({ to: '/$id', params: { id: 'cloud-only' } })
    await until(() => currentChat() === 'cloud-only')
    panel!.openPreview(`${location.origin}/target?manual`)
    await until(() => Boolean(shown('cloud-only') && pageURL('cloud-only')?.includes('manual')))
    await panel!.closeTab('cloud-only')
    await router.navigate({ to: '/$id', params: { id: primary } })
    await until(async () => {
      try {
        await action(background, { action: 'navigate', url: `${location.origin}/target?unvisited` })
        return true
      } catch (error) {
        if (error instanceof Error && error.message.includes('side browser is not connected')) return false
        throw error
      }
    })
    if (panel!.open || !view(background)) {
      throw new Error('An unvisited conversation could not open its own browser in the background')
    }
    root.unmount()
    root = createRoot(element)
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    await until(() => Boolean(element.querySelector('[data-visibility-chat]')))
    await until(async () => {
      try {
        await action(background, { action: 'tabs' })
        return true
      } catch {
        return false
      }
    })
    await action(background, { action: 'navigate', url: `${location.origin}/target?after-restart` })
    if (panel!.open || !view(background)) {
      throw new Error('Restarting the desktop left the background browser disconnected')
    }
    const backgroundPage = view(background)!.getWebContentsId()
    await action(primary, { action: 'navigate', url: `${location.origin}/target?visibility` })
    await until(() => Boolean(shown(primary) && view(primary)))
    const first = view(primary)!.getWebContentsId()
    const active = controls.at(-1)!
    const opened = controls.length
    active.close()
    await until(() => active.readyState === WebSocket.CLOSED)
    await new Promise((resolve) => setTimeout(resolve, 2200))
    if (controls.length !== opened) throw new Error('A dropped browser connection retried without a host request')
    for (const input of [{ action: 'state' }, { action: 'script', code: 'await tab.getAXState()' }]) {
      panel!.close()
      await until(() => !panel!.open)
      await action(primary, input)
      await until(() => Boolean(shown(primary)))
      if (view(primary)!.getWebContentsId() !== first) {
        throw new Error('Revealing a browser replaced the page')
      }
    }
    await Promise.allSettled(element.getAnimations({ subtree: true }).filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished))
    await window.smoke.capture('agent-browser-reveals-panel')
    panel!.close()
    await until(() => !panel!.open)
    await router.navigate({ to: '/$id', params: { id: background } })
    await until(() => Boolean(shown(background)))
    if (view(background)!.getWebContentsId() !== backgroundPage) {
      throw new Error('Visiting the background conversation replaced its browser')
    }
    panel!.close()
    await until(() => !panel!.open)
    await action(primary, { action: 'state' })
    if (panel!.open) {
      throw new Error('Background browsing opened a different conversation’s panel')
    }
    await router.navigate({ to: '/$id', params: { id: primary } })
    await until(() => Boolean(shown(primary)))
    if (view(primary)!.getWebContentsId() !== first) {
      throw new Error('Returning to the owning conversation replaced the page')
    }
    await Promise.allSettled(element.getAnimations({ subtree: true }).filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished))
    await window.smoke.capture('agent-browser-reveals-on-return')
    panel!.close()
    await until(() => !panel!.open)
    followBrowser = false
    await router.navigate({ to: '/$id', params: { id: background } })
    await until(() => currentChat() === background)
    await action(background, { action: 'navigate', url: `${location.origin}/target?canvas` })
    await action(background, { action: 'state' })
    if (!view(background)!.getURL().includes('canvas') || view(background)!.getWebContentsId() !== backgroundPage) {
      throw new Error('The agent could not keep browsing while its canvas conversation hid the browser')
    }
    if (panel!.open) {
      throw new Error('Agent browsing opened the panel of a canvas conversation')
    }
    followBrowser = true
    await router.navigate({ to: '/$id', params: { id: primary } })
    await until(() => currentChat() === primary)
    const newTab = `${location.origin}/target?background-new-tab`
    const pages = () => document.querySelectorAll('[data-browser-session]').length
    const pagesBefore = pages()
    await view(background)!.executeJavaScript(`window.open(${JSON.stringify(newTab)}, '_blank', 'noopener')`, true)
    await until(() => pages() > pagesBefore)
    if (panel!.open || panel!.tabs.some((tab) => tab.id !== primary)) {
      throw new Error('A background conversation’s page opened its new tab in the conversation on screen')
    }
    await router.navigate({ to: '/$id', params: { id: background } })
    const activeURL = () => {
      const tab = panel!.activeTab
      return tab && pageURL(tab.id)
    }
    await until(() => Boolean(panel!.open && activeURL() === newTab))
    const besideTab = `${location.origin}/target?beside-tab`
    await view(panel!.activeTab!.id)!.executeJavaScript(`window.open(${JSON.stringify(besideTab)}, '_blank', 'noopener')`, true)
    await until(() => Boolean(panel!.open && activeURL() === besideTab))
    await closePage(panel!.activeTab!.id)
    await until(() => activeURL() === newTab && pages() === pagesBefore + 1)
    const child = panel!.activeTab!.id
    const opener = view(child)!
    await opener.executeJavaScript(`window.auth = window.open('${location.origin}/target?login', '_blank')
      Boolean(window.auth)`, true)
    const popup = () => document.querySelector<HTMLElement>('[data-browser-popup]')
    await until(() => Boolean(popup() && panel!.activeTab!.id !== child))
    const popupId = Number(popup()!.dataset.browserPopup)
    const fits = async () => {
      const bounds = await window.smoke.popupBounds(popupId)
      const rect = popup()?.getBoundingClientRect()
      return Boolean(bounds && rect && rect.width > 240 && rect.height > 200 &&
        Math.abs(bounds.x - rect.x) <= 1 && Math.abs(bounds.y - rect.y) <= 1 &&
        Math.abs(bounds.width - rect.width) <= 1 && Math.abs(bounds.height - rect.height) <= 1)
    }
    await until(fits)
    await until(() => opener.executeJavaScript<boolean>(`window.auth.location.search === '?login'`))
    await opener.executeJavaScript('window.auth.document.title = "Trusted bank"')
    await until(() => popup()?.parentElement?.textContent?.includes(location.origin) === true)
    if (popup()!.parentElement!.textContent!.includes('Trusted bank')) throw new Error('Page title replaced popup origin')
    await window.smoke.capture('popup-toolbar')
    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    element.append(modal)
    await until(async () => !await window.smoke.popupBounds(popupId))
    modal.remove()
    await until(fits)
    const tab = document.getElementById('panel-tab-' + panel!.activeTab!.id)!
    const corner = popup()!.getBoundingClientRect()
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: corner.x + 20, clientY: corner.y + 10 }))
    await until(async () => Boolean(document.querySelector('[aria-label="Tab actions"]')) && !await window.smoke.popupBounds(popupId))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await until(fits)
    await window.smoke.resize(930, 710)
    await until(fits)
    await window.smoke.resize(1050, 850)
    await until(fits)
    panel!.close()
    await until(async () => !await window.smoke.popupBounds(popupId))
    panel!.selectTab(panel!.activeTab!.id)
    await until(fits)
    await opener.executeJavaScript(`window.auth.nested = window.auth.open('/target?nested', '_blank')
      Boolean(window.auth.nested)`, true)
    await until(() => Boolean(popup() && Number(popup()!.dataset.browserPopup) !== popupId))
    const nestedId = Number(popup()!.dataset.browserPopup)
    await until(async () => Boolean(await window.smoke.popupBounds(nestedId)))
    await opener.executeJavaScript('window.auth.nested.close()')
    await until(async () => !await window.smoke.browserExists(nestedId) && await fits())
    // A different tab beside the popup must not become active on self-close.
    panel!.reorderTabs([panel!.activeTab!.id, background, child])
    await until(() => panel!.tabs[0].id === panel!.activeTab!.id)
    await opener.executeJavaScript('window.auth.setTimeout(() => window.auth.close(), 0)')
    await until(async () => !await window.smoke.browserExists(popupId) && activeURL() === newTab && pages() === pagesBefore + 1)
    if (!await opener.executeJavaScript('window.auth.closed')) throw new Error('Popup close did not reach opener')
    await opener.executeJavaScript(`Boolean(window.open('${location.origin}/target?manual-close', '_blank', 'width=480,height=640'))`, true)
    await until(() => Boolean(popup() && panel!.activeTab!.id !== child))
    const manual = Number(popup()!.dataset.browserPopup)
    await until(async () => Boolean(await window.smoke.popupBounds(manual)))
    await window.smoke.key('W', ['meta'], manual)
    await until(async () => !await window.smoke.browserExists(manual) && activeURL() === newTab && !popup())
    if (window.jaz?.browserPasskeyFallback) {
      await window.smoke.navigationProbe(true)
      try {
        const google = 'https://accounts.google.com'
        const before = await window.smoke.openedURLs()
        await opener.executeJavaScript(`window.auth = window.open('${google}/v3/signin/challenge/pk?state=private', '_blank', 'width=440,height=600')
          Boolean(window.auth)`, true)
        const offer = () => popup()?.parentElement?.querySelector<HTMLButtonElement>('[role="status"] button')
        await until(() => offer()?.textContent === 'Open & Import Cookies')
        if ((await window.smoke.openedURLs()).length !== before.length) throw new Error('Popup opened an external page automatically')
        const id = Number(popup()!.dataset.browserPopup)
        offer()!.click()
        const owner = opener.closest('[data-browser-session]')!
        await until(() => Boolean(activeURL() === newTab && owner.querySelector('[role="status"]')?.textContent?.includes('Import cookies')))
        await until(async () => !await window.smoke.popupBounds(id))
        if ((await window.smoke.openedURLs()).at(-1) !== google + '/') throw new Error('External sign-in leaked the challenge')
        await opener.executeJavaScript('window.auth.close()')
        await until(async () => !await window.smoke.browserExists(id) && !popup())
        owner.querySelector<HTMLButtonElement>('[aria-label="Dismiss passkey notice"]')!.click()
      } finally {
        await window.smoke.navigationProbe(false)
      }
    }
    const early = location.origin + '/early-signin'
    panel!.openPreview(early)
    await until(() => Boolean(popup()))
    const earlyId = Number(popup()!.dataset.browserPopup)
    await until(async () => Boolean(await window.smoke.popupBounds(earlyId)))
    popup()!.parentElement!.querySelector<HTMLButtonElement>('[aria-label="Close popup"]')!.click()
    await until(async () => !await window.smoke.browserExists(earlyId) && activeURL() === early)
    await closePage(panel!.activeTab!.id)
    await until(() => activeURL() === newTab)
    if (unexpected.length) throw new Error(`Visiting a Cloud chat opened local browser sockets: ${unexpected}`)

    await router.navigate({ to: '/$id', params: { id: primary } })
    await until(() => currentChat() === primary)
    await closePage(child)
    if (panel!.open) throw new Error('Closing a background tab opened the current conversation’s panel')
    await router.navigate({ to: '/$id', params: { id: background } })
    await until(() => Boolean(shown(background) && !panel!.tabs.some((tab) => tab.id === child)))
    if (view(background)!.getWebContentsId() !== backgroundPage) throw new Error('Closing a background tab replaced its opener')
    await router.navigate({ to: '/$id', params: { id: primary } })
    await action(primary, { action: 'script', code: `await tab.getAXState()
const scratch = new ArrayBuffer(32 * 1024 * 1024)` })
    await until(() => Boolean(shown(primary)))
    const command = () => window.jaz!.browserCommand({
      webContentsId: first,
      method: 'Runtime.evaluate',
      params: { expression: 'new Promise(resolve => { window.finish = resolve })', awaitPromise: true },
    }).then(() => 'completed', (error: Error) => error.message)
    const pending = command()
    await until(() => view(primary)!.executeJavaScript<boolean>('typeof window.finish === "function"'))
    await window.smoke.key('W', ['meta'], first)
    await until(async () => !await window.smoke.browserExists(first))
    const [interrupted, stale] = await Promise.all([pending, command()])
    if (!/closed/i.test(stale) || interrupted !== stale) {
      throw new Error(`Expected both commands to report a closed tab, received ${interrupted} and ${stale}`)
    }
    await action(primary, { action: 'navigate', url: `${location.origin}/target?reopened` })
    const fresh = await action(primary, { action: 'script', code: 'nodeRepl.write(typeof scratch)' })
    if (!fresh.text.endsWith('undefined') || view(primary)!.getWebContentsId() === first) {
      throw new Error('Closing the browser did not release its page and script scope')
    }

    await action(primary, { action: 'script', code: 'const beforeClose = true' })
    panel!.close()
    await until(() => !panel!.open)
    await closePage(primary)
    await until(() => !panel!.tabs.some((tab) => tab.id === primary))
    if (panel!.open) throw new Error('Closing a hidden page revealed its panel')
    const nextURL = `${location.origin}/target?after-self-close`
    await action(primary, { action: 'navigate', url: nextURL })
    await until(() => Boolean(shown(primary) && pageURL(primary) === nextURL))
    await action(primary, { action: 'state' })
    const context = await action(primary, { action: 'script', code: 'nodeRepl.write(typeof beforeClose)' })
    if (!context.text.endsWith('undefined')) throw new Error('A self-closed page retained its script scope')
  } finally {
    window.WebSocket = Socket
    root.unmount()
    client.clear()
    element.remove()
    disconnectBackend()
    setApiBaseUrl(originalURL)
  }
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 7000
  while (!await check()) {
    if (Date.now() > deadline) {
      throw new Error('Browser visibility did not settle: ' + check.toString())
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
