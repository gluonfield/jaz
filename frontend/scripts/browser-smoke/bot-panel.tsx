import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BotDetails } from '@/components/bots/BotDetails'
import { BotsPanel } from '@/components/bots/BotsPanel'
import { PermissionCard } from '@/components/session/TranscriptPermissions'
import { getAppearance, setAppearance } from '@/lib/appearance'
import { botThreadsQuery, botsQuery } from '@/lib/api/bots'
import { installKeyboardFocus } from '@/lib/dom/keyboardFocus'
import { apiServerMode, setApiServerMode } from '@/lib/api/client'
import { keys } from '@/lib/query/keys'
import { Route as botsIndexRoute } from '@/routes/bots.index'
import type { BotThreadRow, SessionEvent } from '@/lib/api/canonicalThreadTypes'
import type { Bot, BotFile, Loop, LoopRun } from '@/lib/api/types'

// A bot's side panel against a stubbed server: what it owes, is doing and
// did, its routines and their actions, and its AGENTS.md and MEMORY.md edited
// as documents, saved only when edited and never over the bot's newer write.
export async function exerciseBotPanel(): Promise<void> {
  const minutes = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
  const bot: Bot = { id: 'panel', kind: 'bot', name: 'Jaz Self Improvement Bot', agent: 'codex', model: 'an-unusually-long-model-name-to-test-truncation', avatar: { shape: 'hex', color: 'amber' }, unread: false, status: 'idle', updated_at: minutes(0) }
  await window.smoke.resize(1440, 880)
  const schedule = (expr: string) => ({ kind: 'cron', expr, timezone: 'UTC' })
  const routine = (id: string, name: string, expr: string, extra: Partial<Loop> = {}): Loop => ({
    id, bot_id: bot.id, name, prompt: `${name}: check what changed and tell me only what matters.`, schedule: schedule(expr),
    when_missed: 'skip', thread: 'child', status: 'active', runtime: 'acp', created_at: minutes(9000), updated_at: minutes(10), ...extra,
  })
  const audit = routine('l-audit', 'Daily Jaz Cross-Repo Audit', '0 11 * * *')
  let loops = [
    routine('l-heartbeat', 'Heartbeat', '*/30 * * * *', { when_missed: 'catch_up' }),
    audit,
    routine('l-review', 'Review open pull requests across desktop and mobile', '0 9 * * 1-5'),
    routine('l-watch', 'Release checks', '0 9,12,15,18 * * 1-5', { thread: 'main' }),
  ]
  const runs: LoopRun[] = [
    { id: 'r2', loop_id: 'l-heartbeat', thread_id: 'run-child', scheduled_for: minutes(30), started_at: minutes(30), finished_at: minutes(29), status: 'ok', created_at: minutes(30) },
    { id: 'r1', loop_id: 'l-heartbeat', scheduled_for: minutes(60), started_at: minutes(60), finished_at: minutes(60), status: 'error', error: 'Gmail sign-in expired', created_at: minutes(60) },
  ]
  const agents: BotFile = { name: 'BOTS.md', content: '# Jaz Self Improvement Bot\n\nImprove Jaz. Never merge what you have not audited.', version: 'a1', updated_at: '2026-10-09T10:00:00Z' }
  // Written as a bot writes it, so a save that rewrites lines nobody edited
  // (escapes, the final newline) shows.
  const original = '# Memory\n\n- Nothing merges before an audit [Source: review_notes]\n- Augustinas reviews every release\n'
  let memory: BotFile = { name: 'MEMORY.md', content: original, version: 'm1', updated_at: minutes(62) }
  const requests: { method: string; path: string; body?: { content?: string; version?: string; status?: string } }[] = []
  const previousMode = apiServerMode()
  const question: SessionEvent = { session_id: bot.id, at: minutes(17), seq: 17, type: 'permission_request', permission: {
    id: 'question-sync', status: 'pending', questions: [{ id: 'direction', question: 'Which direction should the bot chat sync?', is_other: true, options: [{ label: 'Jaz to agents' }, { label: 'Agents to Jaz' }] }],
  } }
  const prompt = 'Which **region** should I use?'
  const message = `The report is ready. ${prompt}\n\nBoth are available.`
  const plain: BotThreadRow = {
    id: 'region', title: 'Choose a region', description: 'Prepare the report', section: 'waiting', updated_at: minutes(120),
    questions: [{ session_id: bot.id, at: minutes(120), seq: 12, type: 'room_message', room_message: { speaker: 'bot', name: bot.name, text: message } }],
  }
  const threads: BotThreadRow[] = [
    { id: 'sync', title: 'Choose the bot chat sync direction', description: 'Keep messages in sync across Jaz and connected agents.', section: 'waiting', updated_at: minutes(17), questions: [question] },
    plain,
    { id: 'review', title: 'Keep delegated work visible', description: 'Check how results survive a restart and follow-up conversations.', section: 'working', reviewing: true, updated_at: minutes(1) },
    { id: 'stress', title: 'Overnight stress run', description: 'Review overnight results across all three services.', section: 'working', updated_at: minutes(4) },
    { id: 'faces', title: 'Calmer bot faces', description: 'Reduce flicker in a busy sidebar.', section: 'resolved', updated_at: minutes(20) },
    { id: 'quotes', title: 'Compare the supplier quotes', section: 'stopped', updated_at: minutes(67) },
  ]
  const widget = { id: 'widget:1', title: 'Interactive chart', updated_at: minutes(1), widget: {
    title: 'Interactive chart', widget_code: '<svg viewBox="0 0 300 160"><path d="M0 110 Q60 15 150 80 T300 40" fill="none" stroke="#518fdc" stroke-width="5"/></svg>',
  } }
  const apps = Array.from({ length: 24 }, (_, i) => ({
    id: 'app-' + i, title: ['Sync report', 'Traffic overview', 'Response times'][i] ?? (i === 23 ? 'Older report' : 'Weekly report ' + i), updated_at: minutes(i + 2),
  }))
  const opened: string[] = []
  let activityFails = false
  let filesFail = false
  let moreReads = 0
  let answerPath = ''
  let replies = 0
  const originalFetch = window.fetch
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.href)
    if (url.pathname === '/v1/threads/panel/turns' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      const [quote] = body.contexts
      if (body.text !== 'west' || body.mode !== 'steer' || quote.type !== 'reply' || quote.role !== 'assistant' || quote.id !== 'epanel:12' || quote.text !== message) {
        throw new Error('Incorrect reply to task question')
      }
      replies++
      return Response.json({ queued: false }, { status: 201 })
    }
    if (url.pathname.endsWith('/interactive-response')) {
      const body = JSON.parse(String(init?.body))
      if (body.request_id !== question.permission!.id || body.answers.direction.answers.join() !== 'Jaz to agents') {
        return Response.json({ error: 'Missing selection' }, { status: 400 })
      }
      answerPath = url.pathname
      threads[0].section = 'working'
      return Response.json({})
    }
    if (url.pathname === '/v1/apps') return Response.json({ apps: [{ title: 'Audit results', kind: 'document' }] })
    if (url.pathname === '/v1/apps/app-23') return Response.json({ app: { ...apps[23], kind: 'artifact', entry_path: 'index.html' } })
    if (url.pathname === '/v1/apps/app-23/ticket') return Response.json({ app_id: 'app-23', ticket: 'ticket', entry_path: 'index.html' })
    if (url.pathname === '/app-content/app-23/index.html') return new Response('<button>Read the report</button>')
    if (url.pathname === '/v1/bots') {
      const sidebar: Bot[] = [
        { ...bot, id: 'asking', name: 'Asking Bot', status: 'running', waiting: true, updated_at: minutes(20) },
        { ...bot, id: 'busy', name: 'Busy Bot', status: 'running' },
      ]
      return new Response(JSON.stringify({ bots: sidebar }), { headers: { 'Content-Type': 'application/json' } })
    }
    if (url.pathname === '/v1/bots/busy/threads' || url.pathname === '/v1/bots/asking/threads') return Response.json({ threads: [] })
    if (!url.pathname.startsWith('/v1/bots/panel/') && !url.pathname.startsWith('/v1/loops')) {
      return originalFetch(input, init)
    }
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ method, path: url.pathname, body })
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
    switch (`${method} ${url.pathname}`) {
      case 'GET /v1/bots/panel/threads':
        return activityFails ? json({ error: 'Unavailable' }, 503) : json({ threads })
      case 'GET /v1/bots/panel/artifacts':
        if (url.searchParams.get('before') === 'page2') {
          moreReads++
          return json({ items: [apps[0], apps.at(-1)] })
        }
        return json({ items: [apps[0], widget, ...apps.slice(1, 23)], next: 'page2' })
      case 'GET /v1/bots/panel/files':
        return filesFail ? json({ error: 'Unavailable' }, 503) : json({ files: [agents, memory] })
      case 'PUT /v1/bots/panel/files/MEMORY.md':
        if (body.version !== memory.version) {
          return json(memory, 409)
        }
        memory = { ...memory, content: body.content, version: memory.version + '+', updated_at: new Date().toISOString() }
        return json(memory)
      case 'GET /v1/loops':
        return json({ loops })
      case 'GET /v1/loops/l-heartbeat':
        return json({ loop: loops[0], runs })
      case 'POST /v1/loops/l-heartbeat/run':
        return json(runs[0])
      case 'PATCH /v1/loops/l-heartbeat':
        loops = loops.map((loop) => (loop.id === 'l-heartbeat' ? { ...loop, ...body } : loop))
        return json(loops[0])
      case 'DELETE /v1/loops/l-heartbeat':
        loops = loops.filter((loop) => loop.id !== 'l-heartbeat')
        return json({ ok: true })
    }
    return json({ error: `unexpected ${method} ${url.pathname}` }, 404)
  }
  const originalConfirm = window.confirm
  window.confirm = () => true

  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:0;z-index:50;display:flex'
  element.className = 'bg-bg'
  document.body.append(element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  for (const [i, app] of apps.entries()) {
    client.setQueryData(keys.appPreview(app.id, app.updated_at), { entryPath: 'index.html', content: `<section style="padding:30px;font:600 27px system-ui">${app.title}<svg viewBox="0 0 300 140"><polyline points="0,115 40,100 90,110 130,70 170,75 195,57 230,64 300,19" stroke="${i ? '#45817c' : '#ac784a'}" stroke-width="4" fill="none"/></svg></section>` })
  }
  const originalLastBot = localStorage.getItem('jaz.lastBot')
  localStorage.removeItem('jaz.lastBot')
  const rootRoute = createRootRoute()
  const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/bots', component: botsIndexRoute.options.component })
  const botRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/bots/$botId',
    component: () => (
      <>
        <aside className="hidden w-[260px] flex-col sm:flex">
          <BotsPanel mobile={false} />
        </aside>
        <div id="left-chat" className="min-w-0 flex-1 overflow-y-auto px-12 py-6">
          <h2 className="py-6 text-lg font-medium">{bot.name}</h2>
          <PermissionCard event={question} />
          {[...threads, ...threads].map((task, index) => (
            <div key={index} className="my-10 flex flex-col gap-5 text-sm">
              <p className="max-w-[75%] self-end rounded-2xl bg-surface px-4 py-3">{task.title}</p>
              <p>{task.description || task.title}</p>
            </div>
          ))}
        </div>
        <div className="w-[var(--side-panel-width,520px)] shrink-0 bg-bg">
          <Details />
        </div>
      </>
    ),
  })
  function Details() {
    const { botId } = botRoute.useParams()
    return <BotDetails key={botId} bot={{ ...bot, id: botId }} onAdd={(tab) => opened.push(tab.id)} focusName={false} working={false} />
  }
  const threadRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sessions/$sessionId', component: () => <p>thread</p> })
  const router = createRouter({ routeTree: rootRoute.addChildren([indexRoute, botRoute, threadRoute]), history: createMemoryHistory({ initialEntries: ['/bots'] }) })
  const root = createRoot(element)
  let mounts = 0
  function MountProbe() {
    useEffect(() => { mounts += 1 }, [])
    return null
  }
  // The app renders in StrictMode, which mounts every component twice in
  // development; the panel must work the same way here.
  root.render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MountProbe />
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  )

  const until = async (what: string, check: () => boolean) => {
    const end = Date.now() + 5000
    while (!check()) {
      if (Date.now() > end) {
        throw new Error(`Bot panel: ${what}; path=${router.state.location.pathname}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const text = () => document.body.textContent ?? ''
  const find = (label: string) => [...document.querySelectorAll<HTMLElement>('button, a, summary, [role="link"]')].find((item) => (item.getAttribute('aria-label') === label || item.textContent?.trim().startsWith(label)) && item.getBoundingClientRect().height)
  const click = async (label: string) => {
    let target: HTMLElement | undefined
    await until(`no control "${label}"`, () => Boolean(target = find(label)))
    target!.scrollIntoView({ block: 'nearest' })
    await new Promise(requestAnimationFrame)
    const bounds = target!.getBoundingClientRect()
    const x = Math.round(bounds.x + bounds.width / 2)
    const y = Math.round(bounds.y + bounds.height / 2)
    if (!target!.contains(document.elementFromPoint(x, y))) {
      throw new Error(`Bot panel: "${label}" is covered`)
    }
    await window.smoke.pointer('mouseMove', x, y)
    await window.smoke.pointer('mouseDown', x, y)
    await window.smoke.pointer('mouseUp', x, y)
  }
  const type = async (letters: string) => {
    for (const letter of letters) {
      await window.smoke.key(letter)
    }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 350))
  const capture = async (name: string) => {
    await settle()
    await window.smoke.capture(name)
  }
  const wasDark = document.documentElement.classList.contains('dark')
  const dark = (on: boolean) => document.documentElement.classList.toggle('dark', on)
  const editor = () => document.querySelector<HTMLElement>('[role="dialog"] .ProseMirror')
  const group = (name: string) => document.querySelector<HTMLElement>(`section[aria-label="${name}"]`)
  const groupOf = (title: string) => find(title)?.closest('section')?.getAttribute('aria-label')
  const tasksShown = () => Boolean(group('Waiting on you'))
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  const openFile = async (name: string) => {
    await click(name)
    await until(`${name} did not open with editor focus`, () =>
      document.activeElement === editor() && dialog()?.getAttribute('aria-label') === name && getComputedStyle(dialog()!).transform === 'none',
    )
  }
  const selected = () => document.querySelector('[role="tablist"][aria-label="Bot details"] [aria-selected="true"]')
  const tabpanel = () => document.getElementById(selected()!.getAttribute('aria-controls')!)!
  const checkTabs = (where: string) => {
    const tablist = selected()!.parentElement!
    const list = tablist.getBoundingClientRect()
    const card = tablist.parentElement!.getBoundingClientRect()
    const tabs = [...tablist.children]
    if (tabs.map((tab) => tab.getAttribute('aria-label')).join() !== 'Tasks,Artifacts,Routines,Identity' || list.left < card.left || list.right > card.right) {
      throw new Error(`Bot panel: the named tabs did not fit ${where}`)
    }
    for (const tab of tabs) {
      const { left, top, width, height } = tab.getBoundingClientRect()
      const name = tab.getAttribute('aria-label')!
      const label = tab.querySelector('span')!
      const visible = label.getBoundingClientRect().width > 0 && getComputedStyle(label).opacity === '1'
      const hit = [[-14, 0], [14, 0], [0, -14], [0, 14]].every(([x, y]) =>
        document.elementFromPoint(left + width / 2 + x, top + height / 2 + y)?.closest('[role="tab"]') === tab,
      )
      const tip = document.elementFromPoint(left + width / 2, top + height / 2)?.closest('[title]')?.getAttribute('title')
      if (!hit || !(tab.querySelector('svg')?.getBoundingClientRect().width) || tip !== (visible ? undefined : name) || visible !== (card.width >= 365 || tab === selected()) || (visible && (label.textContent !== name || label.scrollWidth > label.clientWidth))) {
        throw new Error(`Bot panel: ${name} does not have the right target, icon, tooltip or visible label ${where}`)
      }
    }
    return list.width
  }

  try {
    await until('a fresh Bots page did not focus its first bot', () => router.state.location.pathname === '/bots/busy' && element.querySelector('a[href="/bots/busy"]')?.getAttribute('aria-current') === 'page')
    await capture('bot-first-selected')
    localStorage.setItem('jaz.lastBot', 'asking')
    await router.navigate({ to: '/bots' })
    await until('Bots did not restore the remembered selection', () => router.state.location.pathname === '/bots/asking')
    localStorage.setItem('jaz.lastBot', 'removed')
    const listed = client.getQueryData(botsQuery.queryKey)!
    client.setQueryData(botsQuery.queryKey, listed.map((item) => ({
      ...item,
      pinned: item.id === 'busy' ? 1 : 2,
      updated_at: item.id === 'busy' ? minutes(40) : minutes(1),
    })))
    await router.navigate({ to: '/bots' })
    await until('an unavailable remembered bot did not fall back to the first pin', () => router.state.location.pathname === '/bots/busy' && element.querySelector('a[href="/bots/busy"]')?.getAttribute('aria-current') === 'page')
    client.setQueryData(botsQuery.queryKey, [])
    await router.navigate({ to: '/bots' })
    await until('an empty Bots page did not keep its creation control', () => router.state.location.pathname === '/bots' && Boolean(find('New bot')))
    client.setQueryData(botsQuery.queryKey, listed)
    await router.navigate({ to: '/bots/$botId', params: { botId: 'panel' } })
    dark(false)
    await until('Tasks did not open', () => selected() === find('Tasks') && tasksShown())
    if (mounts !== 2) throw new Error(`Bot panel: development StrictMode mounted ${mounts} times`)
    const tabLayout = checkTabs('on the desktop panel')
    const activityKey = botThreadsQuery(bot.id).queryKey
    const left = element.querySelector<HTMLElement>('#left-chat')!
    left.scrollTop = 185
    await settle()
    const top = left.scrollTop
    let scrolls = 0
    left.addEventListener('scroll', () => { scrolls++ })
    if (top <= 0) throw new Error('Left pane is not scrolled')
    for (const mode of ['local', 'cloud'] as const) {
      setApiServerMode(mode)
      await client.invalidateQueries({ queryKey: activityKey })
      const both = async (name: string) => {
        for (const theme of ['light', 'dark']) {
          dark(theme === 'dark')
          await capture(`details-${mode}-${name}-${theme}`)
        }
        dark(false)
      }
      await until('Missing task bands', () => tasksShown() && Boolean(group('Resolved')))
      if (group('Stopped') || group('Resolved')?.querySelector('button')?.textContent !== 'Resolved2') throw new Error('Stopped thread not counted in Resolved')
      if (groupOf('Overnight stress run') !== 'Working' || groupOf('Choose the bot chat') !== 'Waiting on you') throw new Error('Task groups are wrong')
      const waiting = group('Waiting on you')!
      const gap = waiting.querySelectorAll('button')[1].getBoundingClientRect().top - waiting.querySelector('button')!.getBoundingClientRect().bottom
      if (Math.abs(gap - 5) > 0.25) throw new Error('Unexpected hover gap ' + gap)
      await both('tasks')
      for (const row of threads) {
        const button = find(row.title)!
        const time = button.querySelector('time')!
        if (button.title || button.textContent !== row.title + time.textContent + (row.section === 'waiting' ? 'Answer' : '')) {
          throw new Error('Unexpected thread subtitle or missing action: ' + button.textContent)
        }
      }
      if (waiting.querySelector('input[aria-label="Reply to bot"]')) throw new Error('Collapsed task mounted its reply form')
      await click(plain.title)
      await settle()
      const input = waiting.querySelector<HTMLInputElement>('input[aria-label="Reply to bot"]')!
      if (!input.form?.textContent?.includes('Both are available.')) throw new Error('Task context missing from the expanded question')
      if (input.closest('[inert]') || !input.getBoundingClientRect().height || opened.length) throw new Error('Task reply did not open inline')
      input.focus()
      await type('west')
      await click(plain.title)
      await settle()
      await click(plain.title)
      await settle()
      if (input.value !== 'west' || !input.isConnected) throw new Error('Folding a question lost its draft')
      await both('task-reply')
      const before = replies
      await click('Send reply')
      await until('Missing reply confirmation', () => waiting.textContent!.includes('Reply sent'))
      if (replies !== before + 1 || input.value || groupOf(plain.title) !== 'Waiting on you' || opened.length) throw new Error('Reply navigated or prematurely dismissed the wait')
      await click(plain.title)
      await settle()
      await click(threads[0].title)
      await settle()
      const choice = waiting.querySelector<HTMLInputElement>('input[type=radio]')!
      if (!choice.getBoundingClientRect().height || choice.closest('[inert]') || opened.length) {
        throw new Error('Question did not expand in place')
      }
      choice.click()
      await both('answer')
      const submit = [...waiting.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Submit')!
      submit.click()
      await until('Submitting the inline answer did not move the row', () => groupOf(threads[0].title) === 'Working')
      const owner = mode === 'local' ? 'sessions' : 'threads'
      if (answerPath !== '/v1/' + owner + '/panel/interactive-response' || selected() !== find('Tasks')) {
        throw new Error('Incorrect question owner or navigation ' + answerPath)
      }
      threads[0].section = 'waiting'
      await client.invalidateQueries({ queryKey: activityKey })
      await until('Missing waiting row', () => groupOf(threads[0].title) === 'Waiting on you')
      await click('Resolved')
      await until('Closed worker missing from Resolved', () => groupOf('Calmer bot faces') === 'Resolved' && groupOf('Compare the supplier') === 'Resolved')
      await settle()
      await both('resolved')
      await click('Artifacts')
      await until('Missing visual artifacts', () => !!find('Sync report') && !!find('Interactive chart'))
      await until('Visible previews were not rendered', () => !!find('Sync report')?.querySelector('iframe') && !!find('Interactive chart')?.querySelector('iframe'))
      await both('artifacts')
      if (find('Audit results') || moreReads || tabpanel().querySelectorAll('iframe').length >= 24) {
        throw new Error('Document, premature page fetch or eager previews in the artifact gallery')
      }
      tabpanel().scrollTop = tabpanel().scrollHeight
      await until('Older page never loaded', () => !!find('Older report'))
      await until('Offscreen previews kept running', () => !find('Sync report')?.querySelector('iframe'))
      if (moreReads !== 1 || tabpanel().querySelectorAll('[title="Sync report"]').length !== 1) throw new Error('Duplicate page or card')
      const grid = tabpanel()
      grid.scrollTop = grid.scrollHeight
      await settle()
      const position = grid.scrollTop
      for (const action of ['close', 'escape']) {
        await click('Older report')
        const frame = () => document.querySelector<HTMLIFrameElement>('[role=dialog] iframe[title="Older report"]')
        await until('Quick Look did not load the app', () => !!frame())
        await settle()
        if (action === 'close') {
          await click('Close preview')
        } else {
          const box = frame()!.getBoundingClientRect()
          const x = Math.round(box.left + 30)
          const y = Math.round(box.top + 20)
          await window.smoke.pointer('mouseDown', x, y)
          await window.smoke.pointer('mouseUp', x, y)
          await until('The app did not receive focus', () => document.activeElement === frame())
          await window.smoke.key('Escape')
        }
        await until('Quick Look did not close', () => !document.querySelector('[role=dialog]'))
        if (opened.length || grid !== tabpanel() || !position || grid.scrollTop !== position || moreReads !== 1) throw new Error('Preview disturbed the artifact grid')
      }
      moreReads = 0

      await click('Routines')
      await until('routines missing', () => !!find('Heartbeat'))
      await both('routines')
      await click('Identity')
      await until('Missing effort setting', () => tabpanel().textContent!.includes('Effort'))
      await both('identity')
      await click('Change face')
      await until('Avatar shape and color pickers missing', () => document.querySelectorAll('button[aria-pressed="true"]').length >= 2)
      await window.smoke.key('Escape')
      await settle()
      await click('Tasks')
      if (left.scrollTop !== top || scrolls !== 0) throw new Error('Left chat scrolled during drill-in')
    }
    console.warn(JSON.stringify({ leftChat: { top, scrolls, final: left.scrollTop } }))
    setApiServerMode(previousMode)
    const current = client.getQueryData(activityKey)!
    const working = () => group('Working')!.querySelectorAll<HTMLElement>('[data-worker]')
    const [first, second] = working()
    const y = (button: Element) => button.getBoundingClientRect().top
    const topY = y(first)
    const bottomY = y(second)
    const reordered = { threads: [threads[0], plain, threads[3], threads[2], ...threads.slice(4)] }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    try {
      await window.smoke.reducedMotion(false)
      await settle()
      client.setQueryData(activityKey, reordered)
      await until('Working rows snapped when reordered', () => working()[0] === second && y(second) > topY + 1 && y(second) < bottomY - 1)
      await settle()
      client.setQueryData(activityKey, { threads: threads.filter((row) => row.id !== 'stress') })
      await until('Working row did not animate out', () => second.isConnected && Number(getComputedStyle(second.parentElement!).opacity) < 0.95)
      await until('Working row remained after exit', () => !second.isConnected)
      client.setQueryData(activityKey, reordered)
      await until('Working row did not animate in', () => working().length === 2 && Number(getComputedStyle(working()[0].parentElement!).opacity) < 0.95)
      await settle()
      await window.smoke.reducedMotion(true)
      await settle()
      client.setQueryData(activityKey, current)
      await until('Reduced motion reorder failed', () => working()[0]?.dataset.worker === 'review')
      if (Math.abs(y(working()[0]) - topY) > 1 || working()[0].parentElement!.style.transform) throw new Error('Working rows moved with reduced motion')
    } finally {
      await window.smoke.reducedMotion(reduced)
    }
    client.setQueryData(activityKey, { threads: [] })
    await until('Missing empty state', () => text().includes('Nothing waiting on you.'))
    client.setQueryData(activityKey, current)
    await until('New completion did not unfold Resolved', () => group('Resolved')?.querySelector('button')?.getAttribute('aria-expanded') === 'true')
    await settle()
    if (!find('Calmer bot faces')?.matches('[data-worker="faces"]') || !find('Compare the supplier')?.matches('[data-worker="quotes"]')) {
      throw new Error('Historical rows did not retain their real thread IDs')
    }
    // In the sidebar a bot waiting on the person always has a dot; a working
    // one has its face, and a dot only once effects are off and the face
    // holds still.
    const dotOf = (name: string) => [...document.querySelectorAll('a')].find((link) => link.textContent?.includes(name))?.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null
    await until('the sidebar never listed the bots', () => text().includes('Asking Bot') && text().includes('Busy Bot'))
    if (dotOf('Asking Bot') !== 'Waiting for your answer' || dotOf('Busy Bot') !== null) {
      throw new Error(`Bot panel: sidebar dots are ${dotOf('Asking Bot')} and ${dotOf('Busy Bot')}`)
    }
    const effects = getAppearance().effects
    setAppearance({ effects: false })
    await until('a working bot with a still face showed no dot', () => dotOf('Busy Bot') === 'Running')
    setAppearance({ effects })
    await capture('bot-panel-history')
    activityFails = true
    client.removeQueries({ queryKey: activityKey })
    await click('Identity')
    await click('Tasks')
    await until('Missing failure state', () => text().includes('Couldn’t load threads.'))
    activityFails = false
    await client.invalidateQueries({ queryKey: activityKey })
    await until('Tasks did not return', tasksShown)

    installKeyboardFocus()
    await click('Routines')
    await until('routines did not list their schedules', () =>
      find('Heartbeat')?.textContent === 'HeartbeatEvery 30 minutes' &&
      find(audit.name)?.textContent === audit.name + 'Daily · 11:00 AM' &&
      !tabpanel().querySelector('h3, svg'),
    )
    for (const width of [324, 244]) {
      element.style.setProperty('--side-panel-width', width + 'px')
      checkTabs('at ' + width)
      for (const loop of loops) {
        const row = find(loop.name)!
        const [title, schedule] = row.children
        const name = title.getBoundingClientRect()
        const timing = schedule.getBoundingClientRect()
        const clipped = [row, ...row.querySelectorAll('span')].some((part) =>
          part.scrollWidth > part.clientWidth || part.scrollHeight > part.clientHeight,
        )
        if (name.left !== timing.left || timing.top < name.bottom || clipped) {
          throw new Error(`Bot panel: ${loop.name} and its schedule do not stack cleanly at ${width}px`)
        }
        if (width === 324 && loop === audit && name.height > parseFloat(getComputedStyle(title).lineHeight) + 1) {
          throw new Error('Bot panel: a routine name that fits the panel still wraps')
        }
      }
      const shot = width === 324 ? 'bot-panel-routines' : 'bot-panel-routines-narrow'
      await capture(shot)
      dark(true)
      await capture(shot + '-dark')
      dark(false)
    }
    element.style.removeProperty('--side-panel-width')
    await window.smoke.key('Tab')
    await until('Tab did not focus the first routine', () => document.activeElement === find('Heartbeat') && getComputedStyle(document.activeElement!).outlineStyle !== 'none')
    await window.smoke.key('Enter')
    await until('Enter did not open the focused routine', () => dialog()?.getAttribute('aria-label') === 'Heartbeat')
    await window.smoke.key('Escape')
    await until('Escape did not close routine details', () => !dialog())
    await click('Heartbeat')
    await until('the routine modal is missing its facts', () => text().includes('Catches up with one run') && text().includes('A side chat of its own') && text().includes('Gmail sign-in expired'))
    await capture('bot-panel-routine')
    await click('Run now')
    await until('Run now sent nothing', () => requests.some((request) => request.method === 'POST' && request.path === '/v1/loops/l-heartbeat/run'))
    await click('Pause')
    await until('Pause did not pause and offer Resume', () => requests.some((request) => request.method === 'PATCH' && request.body?.status === 'paused') && Boolean(find('Resume')))
    await click('Delete')
    await until('Delete did not delete and close the routine', () => requests.some((request) => request.method === 'DELETE') && !document.querySelector('[role="dialog"]'))

    await click('Routines')
    await window.smoke.key('End')
    await until('End did not open Identity with the agent settings', () => selected() === find('Identity') && document.activeElement === selected() && tabpanel().textContent!.includes('Who it is') && Boolean(tabpanel().querySelector('[aria-label="Agent"]')) && tabpanel().textContent!.includes('Model'))
    await settle()
    if (checkTabs('with Identity selected') !== tabLayout) {
      throw new Error('Bot panel: the tab strip changes width when the selection changes')
    }
    await window.smoke.key('Right')
    await until('ArrowRight did not wrap to Tasks', () => selected() === find('Tasks') && document.activeElement === selected() && tasksShown())
    await window.smoke.key('Left')
    await until('ArrowLeft did not wrap to Identity', () => selected() === find('Identity') && document.activeElement === selected())
    await window.smoke.key('Home')
    await until('Home did not return to Tasks', () => selected() === find('Tasks') && document.activeElement === selected())
    await window.smoke.key('Tab')
    await until('Tab did not leave the tabs for the open panel', () => tabpanel().contains(document.activeElement))
    await window.smoke.key('Tab', ['shift'])
    await until('Shift+Tab did not return to the selected tab with a focus ring', () => document.activeElement === find('Tasks') && getComputedStyle(document.activeElement!).outlineStyle !== 'none')
    await capture('bot-panel-tabs-keyboard')
    dark(true)
    await capture('bot-panel-tabs-keyboard-dark')
    dark(false)

    await click('Identity')
    const cards = () => [...document.querySelectorAll<HTMLElement>('button')].filter((card) => /Who it is|What it knows/.test(card.textContent ?? ''))
    await until('the identity cards are missing', () => cards().length === 2 && text().includes('Who it is') && text().includes('What it knows'))
    if (cards().map((card) => card.textContent).join('|') !== 'InstructionsWho it is|MemoryWhat it knows' || cards().some((card) => !card.querySelector('svg'))) {
      throw new Error('Bot panel: each card should show its title, short hint and bot shape')
    }
    const model = tabpanel().querySelector<HTMLElement>('[aria-label^="Model:"]')!
    if (model.getBoundingClientRect().left < tabpanel().getBoundingClientRect().left || tabpanel().scrollWidth > tabpanel().clientWidth) {
      throw new Error('Bot panel: the model picker escapes the identity panel')
    }
    await capture('bot-panel-identity')
    dark(true)
    await capture('bot-panel-identity-dark')
    dark(false)

    filesFail = true
    await click('Instructions')
    await until('a failed file request left a silent card', () => Boolean(dialog()?.querySelector('[role="alert"]')))
    await window.smoke.key('Escape')
    await until('the file error did not close', () => !dialog())
    filesFail = false
    await openFile('Instructions')
    if (document.querySelector('[role="dialog"]')!.getBoundingClientRect().width >= window.innerWidth * 0.9) {
      throw new Error('Bot panel: Instructions opened over the whole window instead of in a modal')
    }
    await click('Close')
    await until('Instructions did not close', () => !editor())
    if (requests.some((request) => request.method === 'PUT')) {
      throw new Error('Bot panel: opening and closing a file without editing saved it')
    }

    await openFile('Memory')
    await until('MEMORY.md did not open as a document', () => editor()?.querySelector('h1')?.textContent === 'Memory' && editor()!.querySelectorAll('li').length === 2)
    await window.smoke.key('Escape')
    await until('MEMORY.md did not close', () => !editor())
    if (requests.some((request) => request.method === 'PUT')) {
      throw new Error('Bot panel: opening and closing a file that ends in a list saved it')
    }
    await openFile('Memory')
    await type('Owls')
    await click('Bold')
    await capture('bot-file-editor')
    dark(true)
    await capture('bot-file-editor-dark')
    dark(false)
    await click('Close')
    await until('closing did not save the edit', () => !editor() && memory.version === 'm1+')
    const save = requests.find((request) => request.method === 'PUT')!
    if (save.body?.version !== 'm1' || save.body.content !== original.replace('every release', 'every releaseOwls')) {
      throw new Error('Bot panel: the edit saved as ' + JSON.stringify(save.body))
    }

    await openFile('Memory')
    memory = { ...memory, content: memory.content + '\n- The bot wrote this meanwhile', version: 'bot-write' }
    await type('Bees')
    await until('a save over the bot\'s newer write was not refused', () => text().includes('changed Memory while you were editing'))
    await capture('bot-file-conflict')
    await click('Keep mine')
    await until('Keep mine did not save over the version now on disk', () => memory.version === 'bot-write+' && !text().includes('while you were editing'))
    if (!memory.content.includes('every releaseOwlsBees')) {
      throw new Error('Bot panel: Keep mine lost the edit: ' + memory.content)
    }
    await window.smoke.key('Escape')
    await until('Escape did not close the editor', () => !editor())

    await openFile('Memory')
    await type('Cats')
    await router.navigate({ to: '/sessions/$sessionId', params: { sessionId: 'side-a' } })
    await until('leaving the bot with an unsaved edit lost it', () => !editor() && memory.content.includes('BeesCats'))
    await router.navigate({ to: '/bots/$botId', params: { botId: 'busy' } })
    await until('a different bot inherited Identity', () => selected() === find('Tasks'))
    await click('Routines')
    await router.navigate({ to: '/bots/$botId', params: { botId: 'panel' } })
    await until('returning to the first bot did not restore Identity', () => selected() === find('Identity'))
    await openFile('Memory')
    memory = { ...memory, content: memory.content + '\n- The bot wrote this too', version: 'bot-write-2' }
    await type('Dogs')
    void router.navigate({ to: '/sessions/$sessionId', params: { sessionId: 'side-a' } })
    await until('leaving with an edit the bot overtook did not stay with the draft', () => Boolean(editor()) && text().includes('while you were editing'))
    await click('Keep mine')
    await until('keeping the draft after a refused departure did not save it', () => memory.version === 'bot-write-2+' && memory.content.includes('CatsDogs'))
    await window.smoke.key('Escape')
    await until('Escape did not close the editor after the save', () => !editor())

    await click('Tasks')
    threads[0].section = 'resolved'
    await client.invalidateQueries({ queryKey: activityKey })
    await until('completed thread did not move', () => groupOf(threads[0].title) === 'Resolved')
    threads[0].section = 'working'
    await client.invalidateQueries({ queryKey: activityKey })
    await until('reused thread did not return', () => groupOf(threads[0].title) === 'Working')
    threads[0].section = 'waiting'
    await until('working thread was not refreshed', () => groupOf(threads[0].title) === 'Waiting on you')
  } finally {
    setApiServerMode(previousMode)
    if (originalLastBot === null) localStorage.removeItem('jaz.lastBot')
    else localStorage.setItem('jaz.lastBot', originalLastBot)
    dark(wasDark)
    root.unmount()
    element.remove()
    window.fetch = originalFetch
    window.confirm = originalConfirm
  }
}
