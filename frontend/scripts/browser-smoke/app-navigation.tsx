import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createHashHistory, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createElement, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { MCPAppFrame } from '@/components/apps/MCPAppFrame'
import { useAppContexts } from '@/components/apps/useAppContexts'
import { contextInputs } from '@/lib/messageContext'
import { MCPAppThreadContext, type MCPAppThread } from '@/lib/mcpAppThread'
import { Route as rootRoute } from '@/routes/__root'
import { Route as appRoute } from '@/routes/apps.$serverId.$tool'
import { Route as newRoute } from '@/routes/new'
import { Route as launcherRoute } from '@/routes/launcher'
import { clientRuntime } from '@/lib/clientRuntime'
import { apiServerCapabilities, apiServerMode, setApiServerMode } from '@/lib/api/client'
import type { InitialMessage, SubmitTurn, TurnSubmission } from '@/lib/api/canonicalThreadTypes'
import type { CreateSessionInput } from '@/lib/api/sessions'
import type { AgentSettings } from '@/lib/api/types'
import { NEW_SESSION_AGENT_KEY, NEW_SESSION_DRAFT_KEY } from '@/lib/newSessionConfig'

const CALL = { arguments: { record: 'jim' }, result: { content: [] } }
// The policy Jaz's backend puts first in an app with no declared origins.
const POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">`
const NO_DRAFT = { contexts: [], removeContext: () => {}, replaceContexts: () => {} }

// A thread's inline app view over the production frame and its state reports.
function InlineView({ sent, expanded }: { sent: unknown[]; expanded: unknown[] }) {
  const contexts = useAppContexts(NO_DRAFT)
  const { report, take } = contexts
  const thread = useMemo<MCPAppThread>(() => ({
    id: 'view-thread',
    send: (text) => sent.push({ text, contexts: contextInputs(take()) }),
    setModelContext: report,
    expand: (_view, app, call) => expanded.push({ app, call }),
  }), [sent, expanded, report, take])
  return (
    <MCPAppThreadContext value={thread}>
      <button id="elsewhere">Elsewhere</button>
      <MCPAppFrame app={{ server_id: 'crm', tool: 'card' }} call={CALL} inline active />
      <output>{contexts.contexts.map((context) => (context.type === 'app' ? `${context.tool}: ${context.text}` : '')).join()}</output>
    </MCPAppThreadContext>
  )
}

export async function exerciseAppNavigation() {
  const sourceURL = location.href
  const html = POLICY + await fetch('/navigation-app.html').then((response) => response.text())
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:0;z-index:1;background:var(--color-bg)'
  document.body.append(element)
  const root = createRoot(element)
  const originalFetch = window.fetch
  const locations = new Map<MessageEventSource, { path: string; instance: number }>()
  let thread = ''
  const views: Record<string, unknown> = {}
  const sent: unknown[] = []
  const reads: string[] = []
  const expanded: unknown[] = []
  const observe = (event: MessageEvent) => {
    if (event.data?.type === 'navigation-peer' && event.source) locations.set(event.source, event.data)
    if (event.data?.type !== 'navigation-peer-view') return
    if (event.source === document.querySelector<HTMLIFrameElement>('iframe[title="card"]')?.contentWindow) views[event.data.event] = event.data.detail
    else if (event.data.event === 'message' && event.source === document.querySelector<HTMLIFrameElement>('iframe[title="tasks"]')?.contentWindow) thread = event.data.detail ? 'refused' : 'started'
  }
  const settings: AgentSettings = {
    providers: [], agents: ['codex'],
    acp: { codex: { enabled: true, model: 'gpt', reasoning_effort: 'medium' } },
    acp_auth: { codex: { authenticated: true, ready: true, api_key_configured: false, login_command_available: false } },
    acp_options: { codex: { local: true, supports_auth: false, reasoning_efforts: [], models: [{ value: 'gpt', label: 'GPT', reasoning: { status: 'ready', efforts: ['medium'], default_effort: 'medium' } }] } },
  }
  const sessions: (CreateSessionInput & { initial_message?: InitialMessage })[] = []
  const project = {
    id: 'repo', name: 'repo', role: 'admin', repos: [],
    local_folders: [{ id: 'fld_repo', device_id: 'local', path: '/fixture/repo', label: 'repo', is_default: true, worktree_mode: 'lazy' }],
  }
  const launcherOpens: string[] = []
  const originalLauncher = { openInMain: clientRuntime.openInMain, hideLauncher: clientRuntime.hideLauncher }
  const originalMode = apiServerMode()
  const originalCapabilities = apiServerCapabilities()
  const prompts: SubmitTurn[] = []
  const originalAgent = localStorage.getItem(NEW_SESSION_AGENT_KEY)
  const originalSidebar = localStorage.getItem('jaz.sidebar')
  localStorage.setItem(NEW_SESSION_AGENT_KEY, 'codex')
  window.addEventListener('message', observe)
  window.fetch = async (input, init) => {
    const url = String(input)
    if (url.endsWith('/v1/spaces')) return Response.json({ spaces: [project] })
    if (url.endsWith('/v1/mcp/apps')) return Response.json({ entrypoints: ['crm', 'tasks'].map((id) => ({ server_id: id, tool: 'show', title: id, type: 'global' })) })
    if (url.includes('/resource?tool=')) {
      reads.push(url)
      return Response.json({ html })
    }
    if (url.endsWith('/tools/call')) return Response.json({ content: [] })
    if (url.endsWith('/v1/settings/agents')) {
      return Response.json(settings)
    }
    if (url.endsWith('/v1/acp/agents/codex/models')) return Response.json({ models: settings.acp_options?.codex.models })
    if (url.endsWith('/v1/threads') && init?.method === 'POST') {
      sessions.push(JSON.parse(String(init.body)))
      return Response.json({ id: 'thread-smoke', slug: 'thread-smoke' })
    }
    if (url.endsWith('/v1/threads/thread-smoke/turns') && init?.method === 'POST') {
      const prompt: SubmitTurn = JSON.parse(String(init.body))
      prompts.push(prompt)
      return Response.json({
        queued: false,
        replayed: false,
        turn: {
          id: 'turn-smoke', thread_id: 'thread-smoke', client_request_id: prompt.client_request_id, status: 'running',
          actor_user_id: 'local', created_at: new Date().toISOString(), turn_epoch: 1,
        },
      } satisfies TurnSubmission)
    }
    if (url.includes('/v1/')) return new Response('Unavailable in this fixture', { status: 503 })
    return originalFetch(input, init)
  }
  window.history.replaceState(window.history.state, '', location.pathname)
  const history = createHashHistory()
  history.replace('/apps/crm/show?path=%2Fr%2Fjim')
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/apps/$serverId/$tool', validateSearch: appRoute.options.validateSearch }),
      createRoute({ getParentRoute: () => rootRoute, path: '/new', component: newRoute.options.component, validateSearch: newRoute.options.validateSearch }),
      createRoute({ getParentRoute: () => rootRoute, path: '/sessions/$sessionId', component: () => <p>Thread</p> }),
      createRoute({ getParentRoute: () => rootRoute, path: '/view', component: () => <InlineView sent={sent} expanded={expanded} /> }),
      createRoute({ getParentRoute: () => rootRoute, path: '/bots', component: () => <p>Bots</p> }),
    ]),
    history,
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`App navigation: ${check.toString()}; host=${router.state.location.href}; peers=${JSON.stringify([...locations.values()])}`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const opaque = (target: Element | null) => {
    if (!target) return false
    for (let node: Element | null = target; node; node = node.parentElement) {
      if (Number(getComputedStyle(node).opacity) < 0.99) return false
    }
    return true
  }
  const settled = () => element.getAnimations({ subtree: true }).every((animation) =>
    animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity,
  )
  const frame = (id: string) => element.querySelector<HTMLIFrameElement>(`iframe[title="${id}"]`)!
  const path = () => router.state.location.search as { path?: string; input?: object }
  const at = (id: string, destination: string) =>
    router.state.location.pathname === `/apps/${id}/show` && path().path === destination && locations.get(frame(id).contentWindow!)?.path === destination
  const click = async (target: Element) => {
    let trusted = false
    target.addEventListener('click', (event) => { trusted = event.isTrusted }, { once: true })
    const bounds = target.getBoundingClientRect()
    const x = Math.round(bounds.x + bounds.width / 2)
    const y = Math.round(bounds.y + bounds.height / 2)
    await window.smoke.pointer('mouseMove', x, y)
    await window.smoke.pointer('mouseDown', x, y)
    await window.smoke.pointer('mouseUp', x, y)
    if (!trusted) throw new Error(`No trusted click reached ${target.getAttribute('aria-label')}`)
  }
  const visit = (id: string, search: { path?: string; input?: Record<string, unknown> } = {}) => router.navigate({ to: '/apps/$serverId/$tool', params: { serverId: id, tool: 'show' }, search })
  const step = async (direction: 'back' | 'forward') => {
    const button = element.querySelector<HTMLButtonElement>(`button[aria-label="Go ${direction}"]`)!
    if (button.disabled) throw new Error(`The ${direction} arrow is disabled`)
    await click(button)
  }
  try {
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    await until(() => locations.size === 2 && at('crm', '/r/jim'))
    await router.navigate({ to: '/new' })
    await visit('crm', { path: '/people' })
    await until(() => at('crm', '/people'))
    const instance = locations.get(frame('crm').contentWindow!)!.instance
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', button: 'person' }, '*')
    await until(() => at('crm', '/r/jim'))
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', button: 'back' }, '*')
    await until(() => at('crm', '/people'))
    await step('forward')
    await until(() => at('crm', '/r/jim'))
    await step('back')
    await until(() => at('crm', '/people'))
    await step('back')
    await until(() => router.state.location.pathname === '/new')
    await step('forward')
    await until(() => at('crm', '/people'))
    await step('forward')
    await until(() => at('crm', '/r/jim'))
    await visit('tasks', { path: '/issue/CAS-1' })
    await until(() => at('tasks', '/issue/CAS-1'))
    await step('back')
    await until(() => at('crm', '/r/jim'))
    await step('forward')
    await until(() => at('tasks', '/issue/CAS-1'))
    await visit('crm')
    await until(() => at('crm', '/r/jim'))
    if (locations.get(frame('crm').contentWindow!)!.instance !== instance) throw new Error('Switching apps remounted CRM')
    await visit('crm', { input: { path: '/r/jane' } })
    await until(() => at('crm', '/r/jane') && !path().input)
    await step('back')
    await until(() => at('crm', '/r/jim'))
    await step('forward')
    await until(() => at('crm', '/r/jane'))
    await visit('crm', { input: { path: '/r/jane' } })
    await until(() => at('crm', '/r/jane') && !path().input)
    await visit('crm', { path: '/people?tags=Advisor' })
    await until(() => at('crm', '/people?tags=Advisor'))
    frame('crm').focus()
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', key: '[' }, '*')
    await until(() => at('crm', '/r/jane'))
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', key: ']' }, '*')
    await until(() => at('crm', '/people?tags=Advisor'))
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', key: 'å', code: 'BracketLeft' }, '*')
    await until(() => at('crm', '/r/jane'))
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', key: '¨', code: 'BracketRight' }, '*')
    await until(() => at('crm', '/people?tags=Advisor'))
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', button: 'replace' }, '*')
    await until(() => at('crm', '/people?tags=Customer'))
    await step('back')
    await until(() => at('crm', '/r/jane'))
    await visit('tasks', { path: '/issue/CAS-2' })
    await until(() => at('tasks', '/issue/CAS-2'))
    if (!element.querySelector<HTMLButtonElement>('button[aria-label="Go forward"]')!.disabled) throw new Error('A new app visit kept the abandoned forward branch')
    frame('crm').contentWindow!.postMessage({ type: 'navigation-peer-action', button: 'filter' }, '*')
    await until(() => locations.get(frame('crm').contentWindow!)?.path === '/people?tags=Advisor')
    if (!at('tasks', '/issue/CAS-2')) throw new Error('An inactive app changed Jaz navigation')
    await window.smoke.capture('app-navigation')
    frame('crm').focus()
    frame('tasks').contentWindow!.postMessage({ type: 'navigation-peer-action', button: 'message' }, '*')
    await until(() => thread === 'refused')
    if (sessions.length) {
      throw new Error('An app the user was not using started a thread')
    }
    const draft = JSON.stringify({ text: 'My own draft', tokens: [] })
    sessionStorage.setItem(NEW_SESSION_DRAFT_KEY, draft)
    thread = ''
    frame('tasks').focus()
    frame('tasks').contentWindow!.postMessage({ type: 'navigation-peer-action', button: 'message' }, '*')
    await until(() => thread !== '')
    if (thread !== 'started') {
      throw new Error(`The app in use could not start a thread: ${thread}`)
    }
    await until(() => router.state.location.pathname === '/sessions/thread-smoke')
    const [appSession] = sessions
    if (sessions.length !== 1 || appSession.title !== 'Email Jim' || appSession.runtime !== 'acp' || appSession.agent !== 'codex'
      || (appSession.directory ?? '') !== '' || (appSession.worktree ?? false) !== false || appSession.model !== 'gpt'
      || appSession.reasoning_effort !== 'medium' || prompts[0]?.text !== 'Email Jim') {
      throw new Error(`The app's thread started wrong: ${JSON.stringify({ sessions, prompts })}`)
    }
    if (sessionStorage.getItem(NEW_SESSION_DRAFT_KEY) !== draft) {
      throw new Error('Starting an app thread discarded the composer draft')
    }
    await step('back')
    await until(() => at('tasks', '/issue/CAS-2'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    if (sessions.length !== 1) {
      throw new Error('Going back from the app thread started it again')
    }

    // An inline view in a thread runs under the policy, knows its thread and
    // posts to it only while the user is working in it.
    await router.navigate({ to: '/view' })
    const card = () => element.querySelector<HTMLIFrameElement>('iframe[title="card"]')!
    const press = (button: string) => card().contentWindow!.postMessage({ type: 'navigation-peer-action', button }, '*')
    await until(() => Boolean(views.host))
    const host = views.host as { context: { displayMode: string; availableDisplayModes: string[]; containerDimensions: { width: number; height?: number }; 'jaz/thread': { id: string } }; capabilities: { message?: object; updateModelContext?: object } }
    if (host.context['jaz/thread']?.id !== 'view-thread' || host.context.displayMode !== 'inline' || host.context.availableDisplayModes.join() !== 'inline,fullscreen' ||
      !(host.context.containerDimensions.width > 0) || 'height' in host.context.containerDimensions || !host.capabilities.message || !host.capabilities.updateModelContext) {
      throw new Error(`An inline view was told the wrong placement: ${JSON.stringify(host)}`)
    }
    press('reach')
    await until(() => views.blocked === 'connect-src')
    element.querySelector<HTMLButtonElement>('#elsewhere')!.focus()
    press('message')
    press('expand')
    await until(() => views.message === true && views.expand === 'inline')
    if (sent.length || expanded.length) throw new Error('A view the user was not using posted to its thread or opened a panel')
    card().focus()
    press('state')
    await until(() => element.querySelector('output')?.textContent === 'card: Jim selected')
    press('message')
    press('expand')
    await until(() => views.message === false && sent.length === 1 && expanded.length === 1 && element.querySelector('output')?.textContent === '')
    if (JSON.stringify(sent) !== JSON.stringify([{ text: 'Email Jim', contexts: [{ type: 'app', id: 'card', text: 'Jim selected' }] }]) ||
      JSON.stringify(expanded) !== JSON.stringify([{ app: { server_id: 'crm', tool: 'card' }, call: CALL }])) {
      throw new Error(`The view's thread received the wrong message or call: ${JSON.stringify({ sent, expanded })}`)
    }
    if (reads.length !== 3) throw new Error(`Opening an app again soon after read it from its server again: ${reads.join(', ')}`)

    // With the sidebar hidden, Chats offer a new chat in the titlebar and
    // Bots, which start bots from their own panel, do not.
    const toggle = () => element.querySelector<HTMLButtonElement>('button[aria-label="Hide sidebar"], button[aria-label="Show sidebar"]')
    const newChat = () => element.querySelector('a[aria-label="New chat"]:not([inert] *)')
    await router.navigate({ to: '/new' })
    await until(() => Boolean(toggle()))
    if (toggle()!.getAttribute('aria-label') === 'Hide sidebar') {
      await click(toggle()!)
    }
    await until(() => Boolean(newChat()))
    await router.navigate({ to: '/bots' })
    await until(() => router.state.location.pathname === '/bots' && toggle()?.getAttribute('aria-label') === 'Show sidebar')
    if (newChat()) {
      throw new Error('Bots offered a new chat in the titlebar')
    }
    const sidebarBounds = () => element.querySelector('.sidebar-column')!.getBoundingClientRect()
    const sidebarWidth = () => sidebarBounds().width
    for (const selected of [false, true]) {
      for (const open of [false, true]) {
        if (selected) await router.navigate({ to: '/bots' })
        else await router.navigate({ to: '/sessions/$sessionId', params: { sessionId: 'sidebar-return' } })
        await until(() => Boolean(toggle()) && settled())
        if ((toggle()!.getAttribute('aria-expanded') === 'true') !== open) await click(toggle()!)
        await until(() => toggle()?.getAttribute('aria-expanded') === String(open) && settled())
        if (open ? sidebarWidth() < 200 : sidebarWidth() !== 0) throw new Error('Sidebar did not reach its starting width')
        await click(element.querySelector('a[aria-label="Bots"]')!)
        await until(() => router.state.location.pathname === '/bots' && toggle()?.getAttribute('aria-expanded') === 'true' && settled())
        if (sidebarWidth() < 200) throw new Error('Bots sidebar did not expand')
        if (newChat()) throw new Error('Bots navigation offered a titlebar new chat')
        console.warn(JSON.stringify({ check: 'Bots sidebar click', selected, open, path: router.state.location.pathname, width: sidebarWidth() }))
        await click(element.querySelector('a[aria-label="Chats"]')!)
        await until(() => router.state.location.pathname === '/sessions/sidebar-return' && toggle()?.getAttribute('aria-expanded') === 'true' && settled())
      }
    }
    const main = element.querySelector('main')!
    const rail = element.querySelector('nav[aria-label="Sections"]')!
    const left = () => main.getBoundingClientRect().left
    const start = left()
    const end = rail.getBoundingClientRect().right
    let moved = false
    let largestGap = 0
    let animationFrame = 0
    const observe = () => {
      const x = left()
      if (x < start - 1 && x > end + 1) moved = true
      largestGap = Math.max(largestGap, Math.abs(x - sidebarBounds().right))
      animationFrame = requestAnimationFrame(observe)
    }
    try {
      observe()
      await click(toggle()!)
      await until(() => Math.abs(left() - end) < 1 && sidebarWidth() === 0 && settled())
      if (!moved && !matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('The thread jumped when the sidebar closed')
      if (largestGap > 1) throw new Error(`The thread moved out of sync with the sidebar by ${largestGap}px`)
    } finally {
      cancelAnimationFrame(animationFrame)
    }
    const workspace = () => element.querySelector<HTMLButtonElement>('button[aria-label="Workspace: Local"]')!
    if (workspace().textContent || workspace().getBoundingClientRect().width === 0 || rail.getBoundingClientRect().width > 60) {
      throw new Error('The collapsed rail did not retain just the workspace mark')
    }
    await click(workspace())
    await until(() => Boolean(document.querySelector('[role="menu"][aria-label="Switch workspace"]')))
    await window.smoke.key('Escape')
    await until(() => workspace().getAttribute('aria-expanded') === 'false')
    const crmPath = locations.get(frame('crm').contentWindow!)!.path
    await click(element.querySelector('a[aria-label="crm"]')!)
    await until(() => at('crm', crmPath))
    if (toggle() || sidebarWidth() !== 0) throw new Error('An app navigation opened the sidebar')
    await click(element.querySelector('a[aria-label="Chats"]')!)
    await until(() => router.state.location.pathname === '/sessions/sidebar-return' && toggle()?.getAttribute('aria-expanded') === 'true' && settled())
    if (sidebarWidth() < 200) throw new Error('Chat sidebar did not reopen')
    if (workspace().textContent !== 'Local' || workspace().getBoundingClientRect().bottom > rail.getBoundingClientRect().top) {
      throw new Error('The workspace name did not return above the rail and list')
    }
    await window.smoke.capture('rail-sidebar-open')
    const newTask = element.querySelector('aside a[href$="/new"]')!
    const projects = element.querySelector('aside a[href$="/projects"]')!
    const row = newTask.getBoundingClientRect()
    if (row.height !== projects.getBoundingClientRect().height) throw new Error('New task and All projects have different row heights')
    let pressedWidth = 0
    newTask.addEventListener('mousedown', () => {
      pressedWidth = newTask.getBoundingClientRect().width
    }, { once: true })
    await click(newTask)
    await until(() => router.state.location.pathname === '/new' && Boolean(main.querySelector('textarea:focus')))
    if (pressedWidth !== row.width) throw new Error('New task shifted on press')
    const pixel = new OffscreenCanvas(1, 1).getContext('2d')!
    await until(() => {
      const landscape = main.querySelector<HTMLCanvasElement>('canvas.absolute.object-cover')
      if (!landscape) return false
      pixel.drawImage(landscape, 0, 0, 1, 1)
      return pixel.getImageData(0, 0, 1, 1).data[3] > 0
    })
    await router.navigate({ to: '/new', search: { space: 'repo' } })
    const projectChip = () => element.querySelector<HTMLButtonElement>('button[aria-label="Project: repo"]')
    await until(() => opaque(projectChip()) && settled())
    await window.smoke.capture('new-task-project')
    await router.navigate({ to: '/new', search: { space: 'repo' }, state: { newThreadPrompt: { text: 'Plugin draft', mode: 'draft' } } })
    await until(() => element.querySelector<HTMLTextAreaElement>('textarea')?.value === 'Plugin draft' && !router.state.location.state.newThreadPrompt)
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (sessions.length !== 1 || router.state.location.pathname !== '/new' || router.state.location.search.space !== 'repo') {
      throw new Error('A plugin draft lost its project or sent before editing')
    }
    const draftInput = element.querySelector<HTMLTextAreaElement>('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draftInput, 'Edited plugin draft')
    draftInput.dispatchEvent(new Event('input', { bubbles: true }))
    await until(() => element.querySelector<HTMLTextAreaElement>('textarea')?.value === 'Edited plugin draft')
    await router.navigate({ to: '/new', search: { space: 'repo' }, state: { newThreadPrompt: { text: 'Project task', mode: 'send' } } })
    await until(() => sessions.length === 2 && router.state.location.pathname === '/sessions/thread-smoke')
    if (sessions[1]?.space_id !== 'repo' || 'directory' in sessions[1] || 'worktree' in sessions[1]) {
      throw new Error(`A Local project task chose its own folder instead of the project's: ${JSON.stringify(sessions[1])}`)
    }
    await window.smoke.resize(790, 810)
    await router.navigate({ to: '/sessions/$sessionId', params: { sessionId: 'thread-smoke' }, search: { settings: 'general' } })
    await until(() => opaque(element.querySelector('[role="dialog"][aria-label="Settings"]')) && settled())
    const appearance = [...element.querySelectorAll('nav[aria-label="Settings sections"] button')].find((button) => button.textContent === 'Appearance')!
    await click(appearance)
    await until(() => appearance.getAttribute('aria-current') === 'page')
    const pane = element.querySelector('section[aria-label="Appearance"]')
    if (pane?.querySelector('h1')?.textContent !== 'Appearance') throw new Error('Settings still showed the previous page after selecting Appearance')
    if (pane.scrollWidth > pane.clientWidth) throw new Error('Appearance overflowed the Settings pane at narrow desktop width')

    await window.smoke.resize(390, 844)
    await until(() => Boolean(element.querySelector('[role="dialog"][aria-label="Settings"] aside button[aria-current="page"]:focus')))
    await window.smoke.key('Enter')
    await until(() => Boolean(element.querySelector('[aria-label="Settings menu"]:focus')))
    await window.smoke.key('Enter')
    await until(() => Boolean(element.querySelector('[role="dialog"][aria-label="Settings"] aside button[aria-current="page"]:focus')))

    await router.navigate({ to: '/new', search: { space: 'repo' } })
    const phoneOptions = () => [...element.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find((button) => button.textContent?.startsWith('GPT'))
    await until(() => Boolean(phoneOptions()))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    phoneOptions()!.click()
    await until(() => opaque(document.querySelector('[role="dialog"][aria-label="Thread settings"]')) && settled())
    await window.smoke.capture('new-task-local-phone')
    if (document.documentElement.scrollWidth > innerWidth) throw new Error('Thread settings overflow the phone viewport')
    await window.smoke.resize(1050, 850)

    clientRuntime.openInMain = (path) => launcherOpens.push(path)
    clientRuntime.hideLauncher = () => {}
    setApiServerMode('local', { ...originalCapabilities, create_with_initial_message: true })
    const promptCount = prompts.length
    const sessionCount = sessions.length
    root.render(<QueryClientProvider client={client}>{createElement(launcherRoute.options.component!)}</QueryClientProvider>)
    const launcherTextarea = 'textarea[placeholder="Ask anything, or drag to capture the screen"]'
    await until(() => Boolean(element.querySelector(launcherTextarea)))
    const launcherInput = element.querySelector<HTMLTextAreaElement>(launcherTextarea)!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(launcherInput, 'Launcher without project')
    launcherInput.dispatchEvent(new Event('input', { bubbles: true }))
    await until(() => element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')?.disabled === false)
    launcherInput.focus()
    await window.smoke.key('Enter')
    await until(() => launcherOpens.length === 1 && !launcherInput.value).catch((error) => {
      throw new Error(`Launcher send stalled: ${JSON.stringify({ launcherOpens, sessions: sessions.slice(sessionCount), prompts: prompts.slice(promptCount), input: launcherInput.value, alert: element.querySelector('[role="alert"]')?.textContent })}`, { cause: error })
    })
    const launcherSession = sessions.at(-1)
    if (sessions.length !== sessionCount + 1 || prompts.length !== promptCount || launcherSession?.initial_message?.text !== 'Launcher without project' || launcherOpens[0] !== '/sessions/thread-smoke') {
      throw new Error(`Launcher direct send did not create and open one session: ${JSON.stringify({ launcherSession, launcherOpens })}`)
    }
    if (launcherSession?.space_id || launcherSession?.directory || launcherSession?.worktree) throw new Error('Launcher inherited a project workspace')

  } catch (error) {
    await window.smoke.capture('app-navigation-failure')
    throw error
  } finally {
    root.unmount()
    setApiServerMode(originalMode, originalCapabilities)
    Object.assign(clientRuntime, originalLauncher)
    client.clear()
    history.destroy()
    window.history.replaceState(window.history.state, '', sourceURL)
    element.remove()
    window.fetch = originalFetch
    window.removeEventListener('message', observe)
    sessionStorage.removeItem(NEW_SESSION_DRAFT_KEY)
    for (const [key, value] of [[NEW_SESSION_AGENT_KEY, originalAgent], ['jaz.sidebar', originalSidebar]] as const) {
      if (value === null) {
        localStorage.removeItem(key)
      } else {
        localStorage.setItem(key, value)
      }
    }
  }
}
