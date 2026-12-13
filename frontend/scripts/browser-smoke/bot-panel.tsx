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
import { fullTime } from '@/lib/format/time'
import { Route as botsIndexRoute } from '@/routes/bots.index'
import type { Bot, BotActivity, BotFile, BotOwed, Loop, LoopRun } from '@/lib/api/types'

// A bot's side panel against a stubbed server: what it owes, is doing and
// did, its routines and their actions, and its AGENTS.md and MEMORY.md edited
// as documents, saved only when edited and never over the bot's newer write.
export async function exerciseBotPanel(): Promise<void> {
  const minutes = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
  const bot: Bot = { id: 'panel', kind: 'bot', name: 'Jaz Self Improvement Bot', agent: 'codex', model: 'an-unusually-long-model-name-to-test-truncation', avatar: { shape: 'hex', color: 'amber' }, unread: false, status: 'idle', updated_at: minutes(0) }
  const owed: BotOwed[] = [
    { id: 4, name: 'Keep delegated work visible', request: 'Keep bot tasks and their results visible across delegated work, restarts and follow-up conversations', next: 'The diff review is checking that results survive a restart. The design review already passed. After both land, the bot rechecks the sidebar counts and the follow-up conversation links, then reports back here with screenshots of both themes.', status: 'in_progress', moving: true, opening_seq: 3, threads: [{ id: 'side-a', title: 'Commitments and lost results', state: 'working' }] },
    { id: 3, request: 'Which fixes matter this week', status: 'in_progress', threads: [{ id: 'side-e', title: 'Fixes triage', state: 'finished' }] },
    { id: 6, request: 'Compare the supplier quotes', status: 'stopped', threads: [{ id: 'side-h', title: 'Quote comparison', state: 'finished' }] },
    { id: 5, request: 'Overnight stress run; done when all overnight checks pass and their results are reviewed', status: 'pending', blocked: true, opening_seq: 9 },
    { id: 2, request: 'Pause prompt suggestions on hidden turns', status: 'waiting_for_user', question_seq: 15, opening_seq: 4 },
    { id: 8, request: 'Choose public artifact sharing defaults', status: 'waiting_for_user', question_seq: 16, threads: [{ id: 'sharing-audit', title: 'Sharing audit', state: 'finished' }] },
    { id: 9, request: 'Choose the bot chat sync direction between Jaz and its connected agents', status: 'waiting_for_user', question_seq: 17 },
    { id: 10, request: 'Resolve deferred bot identity changes', status: 'waiting_for_user', question_seq: 18 },
    { id: 1, request: 'Capacity test with 20 threads', status: 'in_progress', threads: [{ id: 'side-f', title: 'Capacity harness', state: 'finished' }, { id: 'side-g', title: 'Capacity run', state: 'failed' }] },
    { id: 7, request: 'Run the login suites', status: 'in_progress', moving: true, threads: [{ id: 'side-i', title: 'Login suites', state: 'background' }, { id: 'side-j', title: 'Login fix', state: 'finished' }] },
  ]
  // Closed tasks join the history; their threads show only in their modal.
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
  let activityFails = false
  let filesFail = false
  let questionAnswered = false
  const originalFetch = window.fetch
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.href)
    if (url.pathname === '/v1/sessions/panel/interactive-response') {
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
        return json({ items: activity, owed, started })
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
        <div className="hidden min-w-0 flex-1 p-6 sm:block">
          <PermissionCard event={{ session_id: 'panel', seq: 17, at: minutes(0), type: 'permission_request', permission: {
            id: 'question-sync', status: 'pending', questions: [{ id: 'direction', question: 'Which direction should the bot chat sync?', options: [{ label: 'Jaz to agents' }, { label: 'Agents to Jaz' }] }],
          } }} />
        </div>
        <div className="w-[var(--side-panel-width,300px)] shrink-0 bg-surface">
          <BotDetails
            bot={bot}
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
  const tasksShown = () => Boolean(group('Blocked'))
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  const openFile = async (name: string) => {
    await click(name)
    await until(`${name} did not open with editor focus`, () =>
      document.activeElement === editor() && dialog()?.getAttribute('aria-label') === name && getComputedStyle(dialog()!).transform === 'none',
    )
  }
  const body = () => [...dialog()?.querySelectorAll('header ~ *') ?? []].map((part) => part.textContent).join('')
  const threadLines = () => [...dialog()?.querySelectorAll('[aria-label="Threads"] a') ?? []].map((line) => line.textContent).join('|')
  const selected = () => document.querySelector('[role="tablist"][aria-label="Bot details"] [aria-selected="true"]')
  const tabpanel = () => document.getElementById(selected()!.getAttribute('aria-controls')!)!
  const checkTabs = (where: string) => {
    const tablist = selected()!.parentElement!
    const list = tablist.getBoundingClientRect()
    const card = tablist.parentElement!.getBoundingClientRect()
    const tabs = [...tablist.children]
    if (tabs.map((tab) => tab.getAttribute('aria-label')).join() !== 'Activity,Routines,Identity' || list.left < card.left || list.right > card.right) {
      throw new Error(`Bot panel: the named tabs did not fit ${where}`)
    }
    for (const tab of tabs) {
      const { left, top, width, height } = tab.getBoundingClientRect()
      const name = tab.getAttribute('aria-label')!
      const label = tab.querySelector('span')!
      const visible = label.getBoundingClientRect().width > 0 && getComputedStyle(label).opacity === '1'
      const hit = [[-19.5, 0], [19.5, 0], [0, -19.5], [0, 19.5]].every(([x, y]) =>
        document.elementFromPoint(left + width / 2 + x, top + height / 2 + y)?.closest('[role="tab"]') === tab,
      )
      if (!hit || !tab.querySelector('svg') || tab.getAttribute('title') !== name || visible !== (tab === selected()) || (visible && (label.textContent !== name || label.scrollWidth > label.clientWidth))) {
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
    await until('Activity did not open with tasks and history', () => selected() === find('Activity') && tasksShown() && text().includes('Notes cleanup'))
    if (mounts !== 2) throw new Error(`Bot panel: development StrictMode mounted ${mounts} times`)
    if ([...tabpanel().querySelectorAll('h3')].some((heading) => heading.textContent === 'Now') || tabpanel().textContent?.includes('Reviewer')) {
      throw new Error('Bot panel: the separate Now helper block is still visible')
    }
    if (find('Tasks')) {
      throw new Error('Bot panel: tasks have a separate tab instead of appearing in Activity')
    }
    const tabLayout = checkTabs('on the desktop panel')
    const grouped = ['Active', 'Blocked', 'Recently done'].map((name) =>
      [...group(name)?.querySelectorAll('li > button') ?? []].map((row) => row.firstElementChild?.textContent).join('|'),
    )
    const expected = [
      'Keep delegated work visible|Which fixes matter this week|Capacity test with 20 threads|Run the login suites',
      'Overnight stress run|Pause prompt suggestions on hidden turns|Choose public artifact sharing defaults|Choose the bot chat sync direction between Jaz and its connected agents|Resolve deferred bot identity changes',
      'Calmer bot faces|Checked keyboard shortcuts|Restored agent settings',
    ]
    if (grouped.join('\n') !== expected.join('\n')) {
      throw new Error(`Bot panel: tasks are not grouped by state with whole names, got ${grouped.join('\n')}`)
    }
    if (find('Calmer bot faces')?.title !== fullTime(facesClosed) || !find('Calmer bot faces')?.querySelector('time')?.textContent) {
      throw new Error('Bot panel: the recent list lost completion times')
    }
    const headingColor = (name: string) => getComputedStyle(group(name)!.querySelector('h3')!).color
    if (new Set(['Active', 'Blocked', 'Recently done'].map(headingColor)).size !== 3) {
      throw new Error('Bot panel: status headings do not stand apart')
    }
    const long = find('Choose the bot chat sync direction')!.firstElementChild!
    if (long.getBoundingClientRect().height < 36 || long.scrollWidth > long.clientWidth) {
      throw new Error('Bot panel: a long task name is cut off instead of wrapping')
    }
    if (tabpanel().querySelector('details[open], [role="dialog"], [aria-expanded="true"]') || tabpanel().textContent?.includes(owed[0].request) || text().includes('Updated memory') || text().includes('Side chat')) {
      throw new Error('Bot panel: a closed task or history row shows more than its name')
    }
    const rows = [...tabpanel().querySelectorAll('li > :first-child')].filter((row) => !row.closest('details')).map((row) => row.getBoundingClientRect())
    if (rows.some((row) => row.height < 32 || row.left !== rows[0].left || row.right !== rows[0].right)) {
      throw new Error('Bot panel: rows are shorter than one line or not aligned')
    }
    await capture('bot-panel-tasks')
    dark(true)
    await capture('bot-panel-tasks-dark')
    dark(false)
    await window.smoke.resize(390, 844)
    await capture('bot-panel-tasks-phone')
    if ([...tabpanel().querySelectorAll('section, li > *')].some((node) => node.getBoundingClientRect().right > innerWidth || node.getBoundingClientRect().left < 0)) {
      throw new Error('Bot panel: tasks overflow on a phone')
    }
    if (checkTabs('on a phone') !== tabLayout) {
      throw new Error('Bot panel: the tabs change size on a phone')
    }
    await window.smoke.resize(1200, 900)
    element.querySelector<HTMLInputElement>('input[type="radio"]')!.focus()
    await window.smoke.key('Space')
    await click('Submit')
    await until('the pending question did not accept its answer', () => questionAnswered && !find('Submit'))
    const link = (thread: string) => document.querySelector<HTMLElement>(`a[href="/sessions/${thread}"]`)
    const nested = Object.values(started).flat().map((thread) => thread.thread_id)
    if (link('side-a') || nested.some(link) || text().includes('MEMORY.md') || tabpanel().querySelector('ul ul, svg')) {
      throw new Error('Bot panel: the lists show a task\'s threads, threads under threads or raw memory changes')
    }
    await click(owed[0].name!)
    await until('a task did not open a modal with its name, what was asked and all connected threads', () => dialog()?.querySelector('h2')?.textContent === owed[0].name && Boolean(link('side-a')) && Boolean(link('review-a1')) && Boolean(link('review-a2')))
    if (router.state.location.pathname !== '/bots/panel' || dialog()!.querySelector('header')!.textContent !== `${owed[0].name}Working`) {
      throw new Error('Bot panel: a task modal left the bot or lost its name or state')
    }
    if (!body().startsWith('The diff review is checking that results survive a restart. The design review already passed.Threads 3') || !body().endsWith('Full details')) {
      throw new Error(`Bot panel: a task modal did not open on its short summary and threads: ${body()}`)
    }
    await capture('bot-panel-task-modal')
    dark(true)
    await capture('bot-panel-task-modal-dark')
    dark(false)
    const taskDialog = dialog()!
    const collapsedHeight = taskDialog.getBoundingClientRect().height
    let height = collapsedHeight
    let jumped = false
    let frame = 0
    const checkFrame = () => {
      const rect = taskDialog.getBoundingClientRect()
      jumped ||= Math.abs(rect.top + rect.bottom - innerHeight) > 2 || rect.height < height - 1
      height = rect.height
      frame = requestAnimationFrame(checkFrame)
    }
    checkFrame()
    try {
      await click('Full details')
      await until('Full details did not show the whole request and next step', () => taskDialog.querySelector('[aria-label="Request"] p')?.textContent === owed[0].request && taskDialog.querySelector('[aria-label="Next step"] p')?.textContent === owed[0].next)
      await until('Full details did not finish expanding', () => height > collapsedHeight &&
        !taskDialog.getAnimations({ subtree: true }).some((animation) => animation.playState === 'running'))
    } finally {
      cancelAnimationFrame(frame)
    }
    if (jumped) throw new Error('Bot panel: Full details shrank or jumped off centre while opening')
    await window.smoke.capture('bot-panel-task-modal-details')
    dark(true)
    await capture('bot-panel-task-modal-details-dark')
    dark(false)
    await click('Full details')
    await until('Full details did not close', () => find('Full details')?.getAttribute('aria-expanded') === 'false' && Math.abs(taskDialog.getBoundingClientRect().height - collapsedHeight) < 1)
    await window.smoke.resize(390, 844)
    if (dialog()!.getBoundingClientRect().right > innerWidth) throw new Error('Bot panel: a task modal overflows on a phone')
    await capture('bot-panel-task-modal-phone')
    await window.smoke.resize(1200, 900)
    const activityKey = botActivityQuery(bot.id).queryKey
    activityFails = true
    await client.invalidateQueries({ queryKey: activityKey })
    await settle()
    if (!tasksShown() || !link('side-a') || !link('review-a2')) {
      throw new Error('Bot panel: a failed background refresh hid the last loaded tasks or the open one')
    }
    activityFails = false
    await click('Commitments and lost results')
    await until('a task thread did not open', () => router.state.location.pathname === '/sessions/side-a' && !dialog())
    await router.navigate({ to: '/bots/$botId', params: { botId: 'panel' } })
    await until('the panel did not return to Activity', () => selected() === find('Activity') && tasksShown())
    await click('Capacity test with 20 threads')
    await until('a task with several threads did not list every connected one, once', () => Boolean(link('side-f')) && Boolean(link('review-f1')) && Boolean(link('side-g')) && !body().startsWith('Capacity test'))
    await window.smoke.key('Escape')
    await until('Escape did not close the task', () => !dialog())
    await click('Run the login suites')
    await until('a thread working in the background did not show as working', () => threadLines() === 'Login suitesWorking|Login fixFinished')
    await click('Close')
    await click('Overnight stress run')
    await until('an unnamed task lost what was asked', () => body() === owed.find((task) => task.id === 5)!.request)
    await click('Close')
    await click('Pause prompt suggestions on hidden turns')
    await until('a task waiting on you did not offer its question', () => body() === 'Answer in chat' && dialog()!.textContent!.includes('Waiting for you'))
    await capture('bot-panel-task-waiting')
    await click('Answer in chat')
    await until('the question did not open in the bot chat', () => !dialog() && router.state.location.pathname === '/bots/panel' && (router.state.location.search as { message?: number }).message === 15)
    find('Choose public artifact sharing defaults')!.focus()
    await window.smoke.key('Enter')
    await until('a waiting task with a thread did not open from the keyboard', () => threadLines() === 'Sharing auditFinished' && body().startsWith('Answer in chat'))
    await click('Sharing audit')
    await until('a waiting task\'s thread did not open', () => router.state.location.pathname === '/sessions/sharing-audit' && !dialog())
    await router.navigate({ to: '/bots/$botId', params: { botId: 'panel' } })
    await until('the panel did not return to Activity', () => selected() === find('Activity') && tasksShown())
    if (text().includes('He chose option A instead') || text().includes('Legacy') || link('side-d')) {
      throw new Error('Bot panel: legacy commitment rows or a closed task\'s thread leaked into the history')
    }
    await click('Calmer bot faces')
    await until('a closed task did not open its modal with what was asked and its threads', () => dialog()?.querySelector('h2')?.textContent === 'Calmer bot faces' && dialog()!.textContent!.includes('Done') && body() === 'Make the bot faces calmer so a busy sidebar does not flickerThreads 1Faces redesignFinished')
    await capture('bot-panel-task-done')
    await click('Close')
    await click('History')
    await until('history did not reveal older and stopped tasks', () => Boolean(find('Verified partial replies')?.closest('details[open]')) && find('Muse-style identity cards')?.title === fullTime(droppedAt) && Boolean(find('Compare the supplier quotes')?.closest('details[open]')))
    await click('Muse-style identity cards')
    await until('a dropped task did not open its modal', () => dialog()?.querySelector('h2')?.textContent === 'Muse-style identity cards' && dialog()!.textContent!.includes('Dropped') && body() === '')
    await click('Close')
    if (link('run-heartbeat')?.textContent !== 'HeartbeatFailed' || link('run-heartbeat')?.title !== 'Gmail sign-in expired' || !link('run-watch')) {
      throw new Error('Bot panel: a routine run lost its thread, failure or reason')
    }
    await capture('bot-panel-history')
    if (!link('side-c2')?.textContent?.endsWith('Running for 14m') || link('side-c2')?.closest('section')?.getAttribute('aria-label') !== 'Today' || !group('Threads')?.contains(link('side-c2')!)) {
      throw new Error('Bot panel: the newest day lost the running side chat or its state')
    }
    await click('Heartbeat')
    await until('a routine run did not open its thread', () => router.state.location.pathname === '/sessions/run-heartbeat')
    await router.navigate({ to: '/bots/$botId', params: { botId: 'panel' } })
    await until('the panel did not return to Activity', () => selected() === find('Activity') && tasksShown())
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
    await capture('bot-panel-activity')
    dark(true)
    await capture('bot-panel-activity-dark')
    dark(false)
    const current = client.getQueryData(activityKey)!
    client.setQueryData(activityKey, { ...current, owed: [] })
    await until('a bot without open tasks hid its closed tasks or threads', () => !group('Active') && Boolean(group('Recently done')) && text().includes('Notes cleanup'))
    await capture('bot-panel-no-tasks')
    client.setQueryData(activityKey, { owed: [], items: [], started: {} })
    await until('a bot with no tasks or work did not say it has no tasks', () => tabpanel().textContent === 'No tasks yet.')
    await capture('bot-panel-empty')
    dark(true)
    await capture('bot-panel-empty-dark')
    dark(false)
    client.setQueryData(activityKey, current)
    await until('the tasks did not return', () => tasksShown())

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
    await until('ArrowRight did not wrap to Activity', () => selected() === find('Activity') && document.activeElement === selected() && tasksShown())
    await window.smoke.key('Left')
    await until('ArrowLeft did not wrap to Identity', () => selected() === find('Identity') && document.activeElement === selected())
    await window.smoke.key('Home')
    await until('Home did not return to Activity', () => selected() === find('Activity') && document.activeElement === selected())
    await window.smoke.key('Tab')
    await until('Tab did not leave the tabs for the open panel', () => tabpanel().contains(document.activeElement))
    await window.smoke.key('Tab', ['shift'])
    await until('Shift+Tab did not return to the selected tab with a focus ring', () => document.activeElement === find('Activity') && getComputedStyle(document.activeElement!).outlineStyle !== 'none')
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

    await click('Activity')
    const completed = owed.splice(0)
    await client.invalidateQueries({ queryKey: ['bots', bot.id, 'activity'] })
    await until('completed tasks did not leave the open list', () => !group('Active') && !text().includes(completed[0].name!) && text().includes('Notes cleanup') && text().includes('Calmer bot faces'))
    owed.push(...completed)
    await client.invalidateQueries({ queryKey: ['bots', bot.id, 'activity'] })
    await until('new tasks did not appear', () => text().includes(completed[0].name!))
    element.style.setProperty('--side-panel-width', '420px')
    await capture('bot-panel-wide')

    activity.splice(0)
    for (const motion of [{ threads: [{ id: 'background-worker', title: 'Report worker', state: 'background' as const }] }, { moving: true }]) {
      owed.splice(0, owed.length, { id: 8, request: 'Deliver the report', status: 'in_progress', ...motion })
      await client.invalidateQueries({ queryKey: ['bots', bot.id, 'activity'] })
      await until('the moving task did not appear', () => groupOf('Deliver the report') === 'Active')
      owed[0].status = 'waiting_for_user'
      await until('a moving task waited longer than the active polling interval to refresh', () => groupOf('Deliver the report') === 'Blocked')
    }
  } finally {
    if (originalLastBot === null) localStorage.removeItem('jaz.lastBot')
    else localStorage.setItem('jaz.lastBot', originalLastBot)
    dark(wasDark)
    root.unmount()
    element.remove()
    window.fetch = originalFetch
    window.confirm = originalConfirm
  }
}
