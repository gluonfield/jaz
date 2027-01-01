import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BotDetails } from '@/components/bots/BotDetails'
import { BotsPanel } from '@/components/bots/BotsPanel'
import { PermissionCard } from '@/components/session/TranscriptPermissions'
import { getAppearance, setAppearance } from '@/lib/appearance'
import { botActivityQuery, botsQuery } from '@/lib/api/bots'
import { installKeyboardFocus } from '@/lib/dom/keyboardFocus'
import { apiServerMode, setApiServerMode } from '@/lib/api/client'
import { keys } from '@/lib/query/keys'
import { Route as botsIndexRoute } from '@/routes/bots.index'
import type { Bot, BotActivity, BotFile, BotOwed, Loop, LoopRun, SessionEvent } from '@/lib/api/types'

// A bot's side panel against a stubbed server: what it owes, is doing and
// did, its routines and their actions, and its AGENTS.md and MEMORY.md edited
// as documents, saved only when edited and never over the bot's newer write.
export async function exerciseBotPanel(): Promise<void> {
  const minutes = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
  const bot: Bot = { id: 'panel', kind: 'bot', name: 'Jaz Self Improvement Bot', agent: 'codex', model: 'an-unusually-long-model-name-to-test-truncation', avatar: { shape: 'hex', color: 'amber' }, unread: false, status: 'idle', updated_at: minutes(0) }
  const owed: BotOwed[] = [
    { id: 4, name: 'Keep delegated work visible', request: 'Keep bot tasks and their results visible across delegated work, restarts and follow-up conversations', next: 'The diff review is checking that results survive a restart. The design review already passed. After both land, the bot rechecks the sidebar counts and the follow-up conversation links, then reports back here with screenshots of both themes.', status: 'in_progress', moving: true, opening_seq: 3, threads: [{ id: 'side-a', title: 'Commitments and lost results', state: 'working' }] },
    { id: 6, request: 'Compare the supplier quotes', status: 'stopped', threads: [{ id: 'side-h', title: 'Quote comparison', state: 'finished' }] },
    { id: 5, request: 'Overnight stress run; done when all overnight checks pass and their results are reviewed', status: 'pending', blocked: true, opening_seq: 9 },
    { id: 2, question: 'Should suggestions return when the chat is visible?', request: 'Pause prompt suggestions on hidden turns', status: 'waiting_for_user', question_seq: 15, opening_seq: 4 },
    { id: 9, request: 'Choose the bot chat sync direction between Jaz and its connected agents', status: 'waiting_for_user', question_seq: 17 },
    { id: 7, request: 'Run the login suites', status: 'in_progress', moving: true, threads: [{ id: 'side-i', title: 'Login suites', state: 'background' }, { id: 'side-j', title: 'Login fix', state: 'finished' }] },
  ]
  owed.forEach((task, index) => { task.opened_at = minutes(5 + index * 3) })
  // Closed tasks retain their worker links.
  // Older servers also listed commitments and memory changes as rows of their
  // own; the panel drops them.
  const facesClosed = minutes(20)
  const droppedAt = minutes(60 * 24 + 40)
  const activity: (BotActivity | { kind: 'commitment' | 'file_changed'; at: string; title: string; status?: string; text?: string; thread_id?: string })[] = [
    { kind: 'file_changed', at: minutes(62), title: 'MEMORY.md' },
    { kind: 'commitment', at: minutes(21), title: 'Legacy closed commitment', status: 'completed', thread_id: 'side-k' },
    { kind: 'commitment', at: minutes(60 * 24 + 41), title: 'Legacy dropped commitment', status: 'cancelled', text: 'He chose option A instead' },
    { kind: 'task', at: facesClosed, task: { id: 11, name: 'Calmer bot faces', request: 'Make the bot faces calmer so a busy sidebar does not flicker', status: 'completed', threads: [{ id: 'side-d', title: 'Faces redesign', state: 'finished' }] } },
    { kind: 'task', at: minutes(30), task: { id: 13, request: 'Checked keyboard shortcuts', status: 'completed' } },
    { kind: 'task', at: minutes(40), task: { id: 14, request: 'Restored agent settings', status: 'completed' } },
    { kind: 'task', at: minutes(50), task: { id: 15, request: 'Verified partial replies', status: 'completed' } },
    { kind: 'task', at: droppedAt, task: { id: 12, request: 'Muse-style identity cards', status: 'cancelled' } },
    { kind: 'side_chat', at: minutes(14), running: true, title: 'Notes cleanup', status: 'running', thread_id: 'side-c2' },
    { kind: 'side_chat', at: minutes(30), title: 'Merged both reviews into one plan', status: 'idle', thread_id: 'side-b' },
    { kind: 'routine', at: minutes(80), title: 'Grok Bot and Dots watch', status: 'ok', thread_id: 'run-watch' },
    { kind: 'routine', at: minutes(60 * 24 + 5), title: 'Heartbeat', status: 'error', text: 'Gmail sign-in expired', thread_id: 'run-heartbeat' },
    { kind: 'side_chat', at: minutes(60 * 24 + 90), title: 'Jaz bot scheduling design', status: 'idle', thread_id: 'side-c' },
  ]
  // What the bot's threads started in turn, by the thread that started them;
  // the server sends it, and the panel lists none of it.
  const started: Record<string, BotActivity[]> = {
    'side-a': [
      { kind: 'side_chat', at: minutes(12), title: 'Commitments design review', status: 'idle', thread_id: 'review-a1' },
      { kind: 'side_chat', at: minutes(4), running: true, title: 'Commitments diff review', status: 'running', thread_id: 'review-a2' },
    ],
    'side-b': [
      { kind: 'side_chat', at: minutes(50), title: 'Async spawn design review', status: 'idle', thread_id: 'review-b1' },
      { kind: 'side_chat', at: minutes(40), title: 'Async spawn diff review', status: 'error', thread_id: 'review-b2' },
    ],
    'review-b2': [{ kind: 'side_chat', at: minutes(38), title: 'Retry rule second opinion', status: 'idle', thread_id: 'review-b3' }],
    'side-f': [{ kind: 'side_chat', at: minutes(60 * 4), title: 'Harness design review', status: 'idle', thread_id: 'review-f1' }],
  }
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
  const events: SessionEvent[] = [question, { session_id: bot.id, seq: 18, at: minutes(15), type: 'room_message', room_message: {
    name: bot.name, speaker: 'bot', text: '[Release notes](/workspace/release.md)',
  } }]
  const apps = ['Sync report', 'Audit results', 'Traffic overview'].map((title, i) => ({
    id: 'app-' + i, title, kind: i === 1 ? 'document' : 'app', updated_at: minutes(i), source_thread_id: bot.id, status: 'active',
  }))
  const opened: string[] = []
  let activityFails = false
  let filesFail = false
  let questionAnswered = false
  let replySent = false
  const originalFetch = window.fetch
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.href)
    if (url.pathname === '/v1/threads/panel/turns' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      replySent = body.mode === 'steer' && body.text === 'Yes, when visible.' && body.contexts?.[0]?.id === 'epanel:15'
      return Response.json({ ok: true })
    }
    if (url.pathname === '/v1/apps') return Response.json({ apps })
    if (url.pathname === `/v1/${apiServerMode() === 'cloud' ? 'threads' : 'sessions'}/panel/interactive-response`) {
      const body = JSON.parse(String(init?.body))
      questionAnswered = body.request_id === 'question-sync' && body.answers.direction.answers.join() === 'Jaz to agents'
      return Response.json({ ok: true })
    }
    if (url.pathname === '/v1/bots') {
      const sidebar: Bot[] = [
        { ...bot, id: 'asking', name: 'Asking Bot', status: 'running', waiting: true, updated_at: minutes(20) },
        { ...bot, id: 'busy', name: 'Busy Bot', status: 'running' },
      ]
      return new Response(JSON.stringify({ bots: sidebar }), { headers: { 'Content-Type': 'application/json' } })
    }
    if (!url.pathname.startsWith('/v1/bots/panel/') && !url.pathname.startsWith('/v1/loops')) {
      return originalFetch(input, init)
    }
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ method, path: url.pathname, body })
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
    switch (`${method} ${url.pathname}`) {
      case 'GET /v1/bots/panel/activity':
        if (activityFails) {
          return json({ error: 'Unavailable' }, 503)
        }
        return json({ items: activity, owed, started, questions: questionAnswered ? [] : [question] })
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
    client.setQueryData(keys.appPreview(app.id, app.updated_at), i === 1
      ? { entryPath: 'audit.md', content: '# Audit results\n\nAll three services passed their checks.\n\n## Follow-up\n\nCheck mobile upload speeds.' }
      : { entryPath: 'index.html', content: `<section style="padding:30px;font:600 27px system-ui">${app.title}<svg viewBox="0 0 300 140"><polyline points="0,115 40,100 90,110 130,70 170,75 195,57 230,64 300,19" stroke="${i ? '#45817c' : '#ac784a'}" stroke-width="4" fill="none"/></svg></section>` })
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
          {owed.map((task) => (
            <div key={task.id} className="my-10 flex flex-col gap-5 text-sm">
              <p className="max-w-[75%] self-end rounded-2xl bg-surface px-4 py-3">{task.request}</p>
              <p>{task.next || task.question || task.threads?.[0]?.title}</p>
            </div>
          ))}
        </div>
        <div className="w-[var(--side-panel-width,400px)] shrink-0 border-l border-border bg-bg">
          <BotDetails
            bot={bot}
            session={{ id: bot.id }}
            events={events}
            onOpenFile={(file) => opened.push(file.path)}
            onAdd={(tab) => { if (typeof tab === 'object' && 'kind' in tab && tab.kind === 'published-app') opened.push(tab.app.id) }}
            focusName={false}
            working={false}
            threads={[]}
            subagents={[{ key: 'helper', seq: 1, id: 'helper', name: 'Reviewer', status: 'running', started_at_ms: Date.now() - 6 * 60_000, updated_at: minutes(1) }]}
          />
        </div>
      </>
    ),
  })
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
      if (!hit || !tab.querySelector('svg') || tab.getAttribute('title') !== name || visible !== (card.width > 285 || tab === selected()) || (visible && (label.textContent !== name || label.scrollWidth > label.clientWidth))) {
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
    const activityKey = botActivityQuery(bot.id).queryKey
    const left = element.querySelector<HTMLElement>('#left-chat')!
    left.scrollTop = 185
    await settle()
    const top = left.scrollTop
    let scrolls = 0
    left.addEventListener('scroll', () => { scrolls++ })
    if (top <= 0) throw new Error('Left pane is not scrolled')
    for (const mode of ['local', 'cloud'] as const) {
      setApiServerMode(mode)
      questionAnswered = false
      await client.invalidateQueries({ queryKey: activityKey })
      const both = async (name: string) => {
        for (const theme of ['light', 'dark']) {
          dark(theme === 'dark')
          await capture(`details-${mode}-${name}-${theme}`)
        }
        dark(false)
      }
      await until('Missing task bands', () => tasksShown() && Boolean(group('Stopped')))
      if (groupOf('Overnight stress run') !== 'Working' || groupOf('Choose the bot chat') !== 'Waiting on you') throw new Error('Task groups are wrong')
      const waiting = group('Waiting on you')!
      const gap = waiting.querySelectorAll('button')[1].getBoundingClientRect().top - waiting.querySelector('button')!.getBoundingClientRect().bottom
      if (Math.abs(gap - 5) > 0.25) throw new Error('Unexpected hover gap ' + gap)
      await both('tasks')
      await click('Resolved')
      await until('Closed worker missing from Resolved', () => groupOf('Calmer bot faces') === 'Resolved')
      await settle()
      group('Resolved')!.scrollIntoView({ block: 'end' })
      await both('resolved')
      await click('Resolved')
      await click('Choose the bot chat')
      await until('Missing question in the right pane', () => Boolean(tabpanel().querySelector('input[type=radio]')))
      await both('reply')
      const chatChoice = left.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]
      chatChoice.click()
      const paneChoice = tabpanel().querySelector<HTMLInputElement>('input[type=radio]')!
      paneChoice.click()
      await settle()
      if (!chatChoice.checked || !paneChoice.checked) throw new Error('The two forms changed each other’s draft')
      const send = [...tabpanel().querySelectorAll('button')].at(-1)!
      send.click()
      await until('Question answer was not delivered', () => questionAnswered)
      await click('Tasks')
      await click('Keep delegated work visible')
      await until('Worker and nested threads missing', () => Boolean(tabpanel().querySelector('[href="/sessions/review-a2"]')))
      await both('task')
      await click('Tasks')
      await click('Pause prompt suggestions')
      replySent = false
      const input = tabpanel().querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply in chat"]')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Yes, when visible.')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
      await click('Send reply')
      await until('Plain reply missed its original question', () => replySent && text().includes('Reply sent'))
      await click('Tasks')
      await click('Artifacts')
      await until('Real file and app targets missing', () => !!find('Release notes') && !!find('Sync report'))
      await both('artifacts')
      await click('Release notes')
      await click('Sync report')
      if (opened.splice(0).join() !== '/workspace/release.md,app-0') throw new Error('Artifacts did not use the reader and app tab')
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
    client.setQueryData(activityKey, { ...current, owed: [], items: [] })
    await until('Stopped was not hidden when empty', () => !group('Stopped') && text().includes('Nothing waiting on you.'))
    client.setQueryData(activityKey, current)
    await until('New completion did not unfold Resolved', () => Boolean(find('Calmer bot faces')))
    await settle()
    await click('Calmer bot faces')
    await until('Completed task lost its worker', () => Boolean(tabpanel().querySelector('[href="/sessions/side-d"]')))
    await click('Tasks')
    await click('Stopped')
    await settle()
    await click('Compare the supplier')
    await until('Stopped task lost its worker', () => Boolean(tabpanel().querySelector('[href="/sessions/side-h"]')))
    await click('Tasks')
    await click('Thread history')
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
    await until('Missing failure state', () => text().includes('Couldn’t load tasks.'))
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
    await router.navigate({ to: '/bots/$botId', params: { botId: 'panel' } })

    await click('Identity')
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
    const completed = owed.splice(0)
    await client.invalidateQueries({ queryKey: ['bots', bot.id, 'activity'] })
    await until('completed tasks did not leave the open list', () => !find(completed[0].name!) && !!group('Resolved'))
    owed.push(...completed)
    await client.invalidateQueries({ queryKey: ['bots', bot.id, 'activity'] })
    await until('new tasks did not appear', () => text().includes(completed[0].name!))
    element.style.setProperty('--side-panel-width', '420px')
    await capture('bot-panel-wide')

    activity.splice(0)
    for (const motion of [{ threads: [{ id: 'background-worker', title: 'Report worker', state: 'background' as const }] }, { moving: true }]) {
      owed.splice(0, owed.length, { id: 8, request: 'Deliver the report', status: 'in_progress', ...motion })
      await client.invalidateQueries({ queryKey: ['bots', bot.id, 'activity'] })
      await until('the moving task did not appear', () => groupOf('Deliver the report') === 'Working')
      owed[0].status = 'waiting_for_user'
      await until('a moving task waited longer than the active polling interval to refresh', () => groupOf('Deliver the report') === 'Waiting on you')
    }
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
