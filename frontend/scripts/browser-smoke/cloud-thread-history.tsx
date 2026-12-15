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
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { TitlebarActionsOutlet, TitlebarProvider } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { Route as sessionRoute } from '@/routes/sessions.$sessionId'

export async function exerciseCloudThreadHistory() {
  const client = new QueryClient()
  const boardKey = keys.sessionSwarm('second')
  client.setQueryDefaults(boardKey, { staleTime: Infinity })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const sessions = new BrowserSessions()
  const at = '2026-12-01T10:00:00Z'
  const base: SessionMessages = {
    session: { id: 'second', slug: 'second', backend: 'cloud', owner_user_id: 'owner', runtime: 'acp', status: 'idle', created_at: at, updated_at: at, last_attention_at: at },
    messages: [{ seq: 4, role: 'user', content: 'The previous message', blocks: [], created_at: at }],
    events: [], oldest_seq: 4, server_head_seq: 4, replay_cursor: 4, latest_event_seq: 4, has_earlier: false,
    history_revision: 1, history_view: 'baseline', metadata_etag: 'baseline',
  }
  const delta = {
    ...base, oldest_seq: 6, server_head_seq: 6, replay_cursor: 6, latest_event_seq: 6, has_earlier: false,
    messages: [{ seq: 5, role: 'assistant', content: 'The settled reply', blocks: [], created_at: at }],
    history_view: 'settled',
  }
  const rtt = 750
  const reads: string[] = []
  const streams: string[] = []
  const boards: string[] = []
  const refreshing = Promise.withResolvers<void>()
  const closing = Promise.withResolvers<void>()
  const metadata = Promise.withResolvers<void>()
  const lookups: string[] = []
  const origin = 'http://127.0.0.1:5299'
  const oldFetch = window.fetch
  let mirrorReady = false
  let legacyStream = false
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
        user: { id: 'owner', role: 'owner' },
        capabilities: { queue_mutations: true, swarm: true, voice: true, thread_plugin_views: true, public_shares: true },
      })
    }
    if (/\/(voice|plugin-views|public-share)$/.test(url.pathname)) {
      lookups.push(url.pathname)
      await metadata.promise
      init?.signal?.throwIfAborted()
      return Response.json({ providers: [], plugin_views: [], active: false })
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
      const headers = new Headers({ 'Content-Type': 'text/event-stream' })
      if (!legacyStream) headers.set('X-Jaz-Swarm', String(url.pathname.includes('/first/')))
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.close(), { once: true })
          if (!url.pathname.includes('/second/')) return
          send = (event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
        },
      }), { headers })
    }
    if (url.pathname.endsWith('/swarm')) {
      boards.push(url.pathname)
      const revision = boards.length
      if (revision === 2) await refreshing.promise
      if (revision === 4) await closing.promise
      init?.signal?.throwIfAborted()
      return Response.json({ title: `Review board ${revision}`, members: [], messages: [] })
    }
    if (url.pathname.endsWith('/queue') && url.searchParams.has('local_only')) return new Response(null, { status: 204 })
    return Response.json({}, { status: 404 })
  }
  const rows = [
    { id: 'first', status: 'idle', title: 'Cloud chat' },
    { id: 'second', status: 'running', title: 'Desktop-run Cloud chat', runtime_ref: { execution_mode: 'local_acp' as const } },
    { id: 'failed', status: 'failed', title: 'Failed Cloud chat' },
    { id: 'plain', status: 'idle', title: 'Plain Cloud chat' },
  ].map((row) => cloudThreadToSession({ run_id: row.id, created_at: at, updated_at: at, ...row }))
  const layout = createRootRoute({
    component: () => <VoiceProvider><TitlebarProvider><ToastProvider><BrowserSessionsContext.Provider value={sessions}><SidePanelStateProvider>
      <TitlebarActionsOutlet />
      <aside className="w-72">
        <HoverCardGroup>
          {rows.map((session, index) => (
            <SessionRow key={session.id} session={session} shortcut={index === 0 ? 1 : undefined} reserveIconSpace={false} showRuntimeBadge={false} />
          ))}
        </HoverCardGroup>
      </aside>
      <SidePanelSlot value={{ row: host, slot: host }}><Outlet /></SidePanelSlot>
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
  const swarm = () => host.querySelector<HTMLButtonElement>('[aria-label="Swarm overview"]')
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
    await until(() => Boolean(swarm()), 'existing swarm on first thread')
    const cloud = '[aria-label="Cloud thread"]'
    const middle = (rect: DOMRect) => (rect.left + rect.right) / 2
    const failed = box('failed', '[title="Failed"]')
    const gap = box('failed', '[title="Failed"] > span').left - box('failed', `${cloud} svg`).right
    if (row('second').querySelector('[role="img"] svg') || row('first').querySelector(cloud)) {
      throw new Error('Sidebar showed an icon for a thread on this machine, or beside a held shortcut')
    }
    if (gap < 10 || gap > 16 || [box('second', '[title="Running"]'), box('plain', cloud)].some((last) => Math.abs(middle(last) - middle(failed)) > 1) ||
      Math.abs(box('first', 'kbd').right - failed.right) > 1) {
      throw new Error(`Sidebar indicators lost their trailing slots: ${gap}`)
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
    metadata.resolve()
    const expected = ['/v1/settings/voice', ...['first', 'second'].flatMap((id) => [
      `/v1/threads/${id}/plugin-views`, `/v1/threads/${id}/public-share`,
    ])]
    if (lookups.sort().join() !== expected.sort().join()) throw new Error(`Unexpected pending thread reads: ${lookups}`)
    if (swarm() || boards.length) throw new Error(`Thread visits fetched swarm boards: ${boards}`)
    send?.({ type: 'swarm_updated', seq: 7, session_id: 'second', at })
    await until(() => Boolean(swarm()), 'live swarm creation')
    if (boards.length) throw new Error('A closed swarm fetched the board')
    swarm()!.click()
    await until(() => visible('Review board 1'), 'opening the board')
    if (boards.join() !== '/v1/threads/second/swarm') throw new Error(`Unexpected board requests: ${boards}`)
    for (const seq of [8, 9, 10]) send?.({ type: 'swarm_updated', seq, session_id: 'second', at })
    await until(() => boards.length >= 2, 'batched updates on the visible board')
    send?.({ type: 'swarm_updated', seq: 11, session_id: 'second', at })
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (boards.length !== 2) throw new Error('Swarm update interrupted a pending board refresh')
    refreshing.resolve()
    await until(() => visible('Review board 3'), 'catch-up after a pending refresh')
    send?.({ type: 'swarm_updated', seq: 12, session_id: 'second', at })
    await until(() => boards.length === 4, 'refresh before hiding the board')
    host.querySelector<HTMLButtonElement>('[aria-label="Side Panel"][aria-pressed="true"]')!.click()
    await until(() => swarm()?.getAttribute('aria-pressed') === 'false', 'hidden swarm panel')
    send?.({ type: 'swarm_updated', seq: 13, session_id: 'second', at })
    await new Promise((resolve) => setTimeout(resolve, 100))
    closing.resolve()
    await until(() => !client.isFetching({ queryKey: boardKey }), 'hidden read settles')
    if (boards.length !== 4) throw new Error('An update fetched a hidden board')
    swarm()!.click()
    await until(() => visible('Review board 5'), 'reopen picks up changes during the last read')
    legacyStream = true
    click('first')
    await until(() => boards.at(-1) === '/v1/threads/first/swarm' && Boolean(swarm()), 'discovery on older servers')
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
