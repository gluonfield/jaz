import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'
import { SessionRow } from '@/components/sidebar/SessionRow'
import { HoverCardGroup } from '@/components/ui/HoverCard'
import { ToastProvider } from '@/components/ui/toast'
import { cloudThreadToSession } from '@/lib/api/cloudThreads'
import type { SessionEvent, SessionMessages } from '@/lib/api/types'
import { BrowserSessions, BrowserSessionsContext } from '@/lib/browserSessions'
import { refreshCloudAccountStatus, resetCloudAccountState } from '@/lib/cloudAccount'
import { connectRemote, disconnectBackend } from '@/lib/connection'
import { keys } from '@/lib/query/keys'
import { TitlebarProvider } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { Route as sessionRoute } from '@/routes/sessions.$sessionId'

export async function exerciseCloudThreadHistory() {
  const client = new QueryClient()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const sessions = new BrowserSessions()
  const at = '2026-12-01T10:00:00Z'
  const base: SessionMessages = {
    session: { id: 'second', slug: 'second', backend: 'cloud', runtime: 'acp', status: 'idle', created_at: at, updated_at: at, last_attention_at: at },
    messages: [{ seq: 4, role: 'user', content: 'The previous message', blocks: [], created_at: at }],
    events: [], oldest_seq: 4, server_head: 4, replay_cursor: 4, latest_event_seq: 4, has_earlier: false,
    history_revision: 1, history_view: 'baseline',
  }
  const delta = {
    ...base, oldest_seq: 6, server_head: 6, replay_cursor: 6, latest_event_seq: 6, has_earlier: false,
    messages: [{ seq: 5, role: 'assistant', content: 'The settled reply', blocks: [], created_at: at }],
    history_view: 'settled',
  }
  const rtt = 750
  const reads: string[] = []
  const streams: string[] = []
  const origin = 'http://127.0.0.1:5299'
  const oldFetch = window.fetch
  let mirrorReady = false
  let capturedDelta = false
  let send: ((event: SessionEvent) => void) | undefined
  const firstDelta = Promise.withResolvers<Response>()
  const quietDelta = Promise.withResolvers<Response>()
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.origin)
    if (url.pathname === '/.well-known/jaz-server') {
      return Response.json({ ok: true, mode: 'local', auth: 'none', capabilities: { pagination: true, queue_mutations: true } })
    }
    if (url.pathname === '/health') return Response.json({ ok: true, auth_required: false })
    if (url.pathname === '/v1/cloud/status') {
      return Response.json({
        connected: true, active_workspace_id: 'workspace', url: 'https://cloud.example',
        workspaces: [{ id: 'workspace', url: 'https://cloud.example' }],
        capabilities: { queue_mutations: true },
      })
    }
    if (url.pathname === '/v1/threads/first/messages') {
      return Response.json({ ...base, session: { ...base.session, id: 'first', slug: 'first' }, messages: [], queue: [] })
    }
    if (url.pathname === '/v1/threads/second/messages') {
      const after = url.searchParams.get('after_seq')
      reads.push(after ?? (url.searchParams.has('prefer_mirror') ? 'mirror' : 'latest'))
      if (after === '6') return quietDelta.promise
      if (after === '4') {
        if (reads.filter((read) => read === '4').length === 1) return firstDelta.promise
        capturedDelta = true
        return Response.json({ ...delta, queue: [] })
      }
      if (mirrorReady) return Response.json({ checkpoint: false, pages: [{ ...base, queue: [] }, { ...delta, queue: [] }] })
      await new Promise((resolve) => setTimeout(resolve, rtt))
      return Response.json({ ...base, queue: [] })
    }
    if (url.pathname.startsWith('/v1/threads/') && url.pathname.endsWith('/events') && url.searchParams.get('format') === 'session') {
      if (url.pathname.includes('/second/')) streams.push(url.searchParams.get('after_seq') ?? '')
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.close(), { once: true })
          if (!url.pathname.includes('/second/')) return
          send = (event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (url.pathname.endsWith('/queue') && url.searchParams.has('local_only')) return new Response(null, { status: 204 })
    return Response.json({}, { status: 404 })
  }
  const rows = [
    { id: 'first', status: 'idle', title: 'Cloud chat' },
    { id: 'second', status: 'running', title: 'Desktop-run Cloud chat', runtime_ref: { execution_mode: 'local_acp' as const } },
    { id: 'failed', status: 'failed', title: 'Failed Cloud chat' },
    { id: 'plain', status: 'idle', title: 'Plain Cloud chat' },
  ].map((row) => cloudThreadToSession({ run_id: row.id, visibility: 'private', updated_at: at, ...row }))
  const layout = createRootRoute({
    component: () => <VoiceProvider><TitlebarProvider><ToastProvider><BrowserSessionsContext.Provider value={sessions}><SidePanelStateProvider>
      <aside className="w-72">
        <HoverCardGroup>
          {rows.map((session, index) => (
            <SessionRow key={session.id} session={session} shortcutMode shortcutIndex={index < 2 ? index + 1 : undefined} reserveIconSpace={false} showRuntimeBadge={false} />
          ))}
        </HoverCardGroup>
      </aside>
      <Outlet />
    </SidePanelStateProvider></BrowserSessionsContext.Provider></ToastProvider></TitlebarProvider></VoiceProvider>,
  })
  const router = createRouter({
    routeTree: layout.addChildren([createRoute({
      getParentRoute: () => layout, path: '/sessions/$sessionId',
      component: sessionRoute.options.component, validateSearch: sessionRoute.options.validateSearch,
    })]),
    history: createMemoryHistory({ initialEntries: ['/sessions/first'] }),
  })
  const until = async (check: () => boolean, label: string) => {
    const deadline = performance.now() + 5000
    while (!check()) {
      if (performance.now() > deadline) throw new Error(`${label}: ${JSON.stringify({ reads, streams })} ${host.textContent}`)
      await new Promise((resolve) => setTimeout(resolve, 4))
    }
  }
  const visible = (text: string) => host.textContent?.includes(text) === true
  const row = (id: string) => host.querySelector<HTMLAnchorElement>(`a[href="/sessions/${id}"]`)!
  const click = (id: string) => row(id).click()
  const box = (id: string, selector: string) => {
    const element = row(id).querySelector(selector)
    if (!element) throw new Error(`Missing sidebar indicator ${selector} in ${id}`)
    return element.getBoundingClientRect()
  }

  try {
    const error = await connectRemote(origin)
    if (error) throw new Error(error)
    await refreshCloudAccountStatus()
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    await until(() => Boolean(host.querySelector('a[href="/sessions/second"]')), 'thread links')
    const cloud = '[aria-label="Cloud thread"]'
    const icons = [box('first', cloud), box('second', '[aria-label="This machine thread"]'), box('failed', cloud), box('plain', cloud)]
    if (icons.some((icon) => Math.abs(icon.left - icons[0].left) > 1)) throw new Error('Sidebar execution icons shifted columns')
    const running = box('second', '[title="Running"]')
    const failed = box('failed', '[title="Failed"]')
    const firstShortcut = box('first', 'kbd')
    const runningShortcut = box('second', 'kbd')
    if (Math.abs(running.left - failed.left) > 1 || running.left - icons[1].right > 5 ||
      runningShortcut.left - running.right > 7 || Math.abs(firstShortcut.left - runningShortcut.left) > 1) {
      throw new Error('Sidebar dots and shortcuts did not align in compact columns')
    }
    const firstClick = performance.now()
    click('second')
    await until(() => visible('The previous message'), 'cold Cloud history')
    const coldMs = performance.now() - firstClick
    click('first')
    await until(() => !visible('The previous message'), 'left second thread')
    const warmClick = performance.now()
    click('second')
    await until(() => visible('The previous message') && reads.includes('4') && streams.length >= 2, 'cached renderer and resumed stream')
    const warmMs = performance.now() - warmClick
    send?.({ type: 'assistant', seq: 6, session_id: 'second', at })
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (!visible('The previous message') || capturedDelta || visible('The settled reply')) throw new Error('Transcript changed while Cloud was blocked')
    firstDelta.resolve(new Response(null, { status: 304 }))
    await until(() => visible('The settled reply'), 'SSE-triggered catch-up')
    if (!visible('The previous message') || streams.at(-1) !== '4') throw new Error('Catch-up lost history or restarted SSE')
    click('first')
    await until(() => !visible('The previous message'), 'left settled thread')
    client.removeQueries({ queryKey: keys.sessionMessages('second') })
    mirrorReady = true
    const mirrorClick = performance.now()
    click('second')
    await until(() => visible('The settled reply') && reads.includes('6'), 'SQLite-backed visit and 304 revalidation')
    const mirrorMs = performance.now() - mirrorClick
    quietDelta.resolve(new Response(null, { status: 304 }))
    await until(() => client.isFetching({ queryKey: keys.sessionMessages('second') }) === 0, '304 settles')
    if (warmMs >= rtt || mirrorMs >= rtt || reads.join(',') !== 'mirror,4,4,mirror,6') {
      throw new Error(`Unexpected history requests or wait: ${JSON.stringify({ reads, warmMs, mirrorMs })}`)
    }
    return { simulatedCloudRTT: rtt, coldMs, warmMs, mirrorMs }
  } finally {
    root.unmount()
    host.remove()
    client.clear()
    disconnectBackend()
    resetCloudAccountState()
    window.fetch = oldFetch
  }
}
