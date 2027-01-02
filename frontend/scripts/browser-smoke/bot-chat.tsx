import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider, type AnyRouter } from '@tanstack/react-router'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { BotChat } from '@/components/bots/BotChat'
import { BotDetails } from '@/components/bots/BotDetails'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'
import { ThreadView } from '@/components/session/ThreadView'
import { TooltipLayer } from '@/components/ui/Tooltip'
import { ToastProvider } from '@/components/ui/toast'
import { apiBaseUrl, apiServerMode, cachedApiAuthToken, setApiAuthToken, setApiBaseUrl, setApiServerMode } from '@/lib/api/client'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { botsQuery, botThreadsQuery } from '@/lib/api/bots'
import type { Bot, SessionEvent, SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { TitlebarProvider } from '@/lib/titlebar'
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { Route as shell } from '@/routes/__root'
import { Route as BotRoute } from '@/routes/bots.$botId'
import { captureBubble, exerciseBotArrivals } from './bot-arrivals'
import { exercisePanelControls, exerciseTabWidths } from './bot-panel-controls'
import { exerciseHistoryHydration } from './history-hydration'

export async function exerciseBotChat() {
  const backend = await window.smoke.backend()
  const { id, worker } = await fetch(backend + '/exercise-bot-chat').then((response) => response.json()) as { id: string; worker: string }
  const previousBase = apiBaseUrl()
  const previousToken = cachedApiAuthToken(backend)
  setApiBaseUrl(backend)
  setApiAuthToken(backend, 'browser-smoke-credential')
  const bot: Bot = { id, kind: 'bot', name: 'Paint Bot', avatar: { shape: 'circle', color: 'blue' }, unread: false, status: 'idle', created_at: '2026-10-01T10:00:00Z', updated_at: '2026-10-01T10:00:00Z' }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(mcpEntrypointsQuery.queryKey, [])
  client.setQueryData(keys.computerSettings, { enabled: false })
  client.setQueryData(keys.sessionOverview(id), { threads: [], subagents: [] })
  client.setQueryData(keys.sessionRepo(id), { git: false })
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:0;background:var(--color-bg);z-index:1;display:flex'
  document.body.append(element)
  const content = document.createElement('div')
  content.style.cssText = 'flex:1;min-width:0;height:100%'
  const slot = document.createElement('div')
  slot.className = 'contents'
  element.append(content, slot)
  const root = createRoot(content)
  let openDetails = false
  let chatEnabled = true
  function ChatRoute() {
    const { message } = route.useSearch()
    return (
      <TitlebarProvider>
        <ThreadView
          sessionId={id}
          message={message}
          openDetails={openDetails}
          details={(view) => <BotDetails bot={bot} focusName={false} {...view} />}
          chat={chatEnabled ? (view) => <BotChat {...view} bot={bot} bots={[bot]} newBot={false} /> : undefined}
        />
      </TitlebarProvider>
    )
  }
  const rootRoute = createRootRoute()
  const route = createRoute({ getParentRoute: () => rootRoute, path: '/bots/$botId', validateSearch: (search): { message?: number } => ({ message: Number(search.message) || undefined }), component: ChatRoute })
  const router = createRouter({ routeTree: rootRoute.addChildren([route]), history: createMemoryHistory({ initialEntries: [`/bots/${id}`] }) })
  let strictSetups = 0
  let strictCleanups = 0
  function StrictProbe() {
    useEffect(() => {
      strictSetups++
      return () => { strictCleanups++ }
    }, [])
    return null
  }
  const mount = (current: AnyRouter = router) => flushSync(() => root.render(
    <StrictMode>
      <StrictProbe />
      <QueryClientProvider client={client}>
        <ToastProvider>
          <VoiceProvider>
            <TooltipLayer />
            <BrowserWorkspace>
              <SidePanelStateProvider>
                <SidePanelSlot value={{ slot, row: element }}><RouterProvider router={current} /></SidePanelSlot>
              </SidePanelStateProvider>
            </BrowserWorkspace>
          </VoiceProvider>
        </ToastProvider>
      </QueryClientProvider>
    </StrictMode>,
  ))
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (label: string, check: () => boolean) => {
    const deadline = performance.now() + 15_000
    while (!check()) {
      if (performance.now() > deadline) throw new Error('Bot chat: ' + label)
      await sleep(20)
    }
  }
  const paragraph = (text: string) => [...element.querySelectorAll('p')].find((node) => node.textContent === text)
  const viewport = () => element.querySelector<HTMLDivElement>('.overflow-y-auto')!
  const dockTop = () => viewport().parentElement!.querySelector(':scope > .absolute.bottom-0')!.getBoundingClientRect().top
  const page = () => client.getQueryData<SessionMessages>(keys.sessionMessages(id))
  const bubbles = () => [...element.querySelectorAll<HTMLElement>('[class~="group/message"]')]
  const mine = (bubble: Element) => Boolean(bubble.querySelector(':scope > .flex-row-reverse'))
  const painted = async (text: string, name: string, since = 0) => {
    await new Promise(requestAnimationFrame)
    const node = paragraph(text)
    const bounds = node?.getBoundingClientRect()
    const view = viewport().getBoundingClientRect()
    if (!node || !bounds || bounds.top < view.top || bounds.bottom > dockTop() || bounds.width < 20) {
      throw new Error(`Bot chat: ${name} is not visibly inside the viewport: ${JSON.stringify(bounds)}`)
    }
    const bubble = node.closest('[class~="group/message"]')!
    if (mine(bubble) || getComputedStyle(node).visibility !== 'visible') {
      throw new Error('Bot chat: response lost its author or visibility')
    }
    const paint = await captureBubble(name, node, since)
    return { text, bounds: bounds.toJSON(), paint, scrollTop: viewport().scrollTop }
  }
  const emit = async (text: string) => {
    const since = Date.now()
    const response = await fetch(backend + '/exercise-bot-chat/' + encodeURIComponent(text), { method: 'POST' })
    if (!response.ok) throw new Error(await response.text())
    const event = await response.json() as SessionEvent
    await until('SSE did not reach the production cache', () => client.getQueryData<SessionEvent[]>(keys.sessionEvents(id))?.some((candidate) => candidate.seq === event.seq) === true)
    await until('SSE did not reach the DOM', () => Boolean(paragraph(text)))
    await sleep(450)
    return { seq: event.seq, since }
  }
  try {
    const openedAt = Date.now()
    mount()
    await until('historical replies missing before scrolling', () => Boolean(paragraph('Bot response 19')))
    if (strictSetups !== 2 || strictCleanups !== 1) throw new Error('Bot chat fixture is not running development StrictMode')
    // The first animation frame precedes the ResizeObserver that pins the new content.
    await new Promise(requestAnimationFrame)
    const initial = await painted('Bot response 19', 'bot-chat-initial', openedAt)
    const log = viewport()
    if (log.scrollHeight - log.scrollTop - log.clientHeight > 1) throw new Error('The initial chat did not pin to the end')
    const initialReads = await fetch(backend + '/exercise-bot-chat-reads').then((response) => response.json()) as number[]
    if (element.textContent?.includes('Private worker coordination')) throw new Error('Bot chat: internal authorship leaked')
    const history = bubbles()
    const liveSeq = await emit('Live response without scrolling')
    const live = await painted('Live response without scrolling', 'bot-chat-live', liveSeq.since)
    if (live.paint.frames <= initial.paint.frames) throw new Error('Live response used a stale painted frame')
    if (history.some((node) => !node.isConnected)) throw new Error('Bot chat: live delivery replaced history nodes')
    viewport().scrollTop -= 240
    await sleep(80)
    const readerTop = viewport().scrollTop
    const anchor = [...element.querySelectorAll('p')].find((node) => node.getBoundingClientRect().top >= 20 && node.textContent?.startsWith('Bot response'))!
    const anchorBottom = anchor.getBoundingClientRect().bottom
    await emit('New response while reading history')
    if (Math.abs(viewport().scrollTop - readerTop) > 1 || Math.abs(anchor.getBoundingClientRect().bottom - anchorBottom) > 1) {
      throw new Error('Bot chat: live delivery moved the reader')
    }
    const readerScrollDelta = viewport().scrollTop - readerTop
    const readerAnchorDelta = anchor.getBoundingClientRect().bottom - anchorBottom
    viewport().scrollTop = 0
    await until('earlier history never started', () => Boolean(element.querySelector('[aria-busy="true"]')))
    const first = [...element.querySelectorAll<HTMLElement>('[class~="group/message"] p')].find((node) => node.getBoundingClientRect().bottom > viewport().getBoundingClientRect().top)!
    const bottom = first.getBoundingClientRect().bottom
    await fetch(backend + '/exercise-bot-chat-release', { method: 'POST' })
    await until('earlier history did not load', () => !page()!.has_earlier)
    await sleep(100)
    if (!first.isConnected || Math.abs(first.getBoundingClientRect().bottom - bottom) > 1) {
      throw new Error(`Bot chat: loading earlier history moved ${first.textContent} from ${bottom} to ${first.getBoundingClientRect().bottom}, connected=${first.isConnected}, scroll=${viewport().scrollTop}`)
    }
    const earlierAnchorAfter = first.getBoundingClientRect().bottom
    const earlierAnchorDelta = earlierAnchorAfter - bottom
    // A batch can end before the first loaded exchange is rendered.
    viewport().scrollTop = 0
    await until('first loaded exchange was not rendered', () => !!paragraph('Bot response 00'))
    if (Array.from({ length: 20 }, (_, index) => `Bot response ${String(index).padStart(2, '0')}`).some((text) => !paragraph(text)) || page()!.messages.some((message) => !message.from_user)) {
      throw new Error('Bot chat: paging lost replies or human authorship')
    }
    for (const node of bubbles()) {
      const text = node.querySelector('p')?.textContent ?? ''
      if (text.startsWith('Human request') !== mine(node) || bubbles().filter((other) => other.querySelector('p')?.textContent === text).length !== 1) {
        throw new Error('Bot chat: history was duplicated or reclassified: ' + text)
      }
    }
    flushSync(() => root.render(null))
    const reopenedAt = Date.now()
    mount()
    await until('warm StrictMode remount lost the reply', () => Boolean(paragraph('New response while reading history')))
    await sleep(450)
    const warm = await painted('New response while reading history', 'bot-chat-warm', reopenedAt)
    if (warm.paint.frames <= live.paint.frames) throw new Error('Warm remount used a stale painted frame')
    console.warn(JSON.stringify({ botChatPaint: { strictSetups, strictCleanups, initialReads, initial, live: { ...live, deliveredSeq: liveSeq.seq }, warm, readerScrollDelta, readerAnchorDelta, earlierAnchorDelta, earlierAnchorBefore: bottom, earlierAnchorAfter, historyMessages: page()!.messages.length, historyReplies: page()!.events.filter((event) => event.room_message).length, liveReplies: client.getQueryData<SessionEvent[]>(keys.sessionEvents(id))?.filter((event) => event.room_message).length } }))
    const reply = page()!.events.find((event) => event.room_message?.text === 'Bot response 05')
    const target = reply?.source_seq ?? reply?.seq
    if (!target) throw new Error('Missing sequence for the earlier bot response')
    flushSync(() => root.render(null))
    client.removeQueries({ queryKey: keys.sessionMessages(id) })
    client.removeQueries({ queryKey: keys.sessionEvents(id) })
    await window.smoke.resize(1440, 880)
    openDetails = true
    await router.navigate({ to: '/bots/$botId', params: { botId: id }, search: { message: target }, hash: `message-${target}` })
    mount()
    await until('the older room-message deep link did not page and reveal its exact target', () => Boolean(element.querySelector(`[data-message-seq="${target}"]`)))
    await sleep(450)
    const linked = await painted('Bot response 05', 'bot-chat-question-deep-link')
    viewport().scrollTop = viewport().scrollHeight
    const click = async (label: string, scope: Element = element) => {
      const find = () => [...scope.querySelectorAll<HTMLElement>('button,a')].find((node) =>
        node.getBoundingClientRect().height && !node.closest('[inert]') &&
        (node.getAttribute('aria-label') === label || node.textContent?.trim().startsWith(label)))
      await until('missing control ' + label, () => Boolean(find()))
      const control = find()!
      control.scrollIntoView({ block: 'nearest' })
      await sleep(40)
      const box = control.getBoundingClientRect()
      const x = Math.round(box.x + box.width / 2)
      const y = Math.round(box.y + box.height / 2)
      await window.smoke.pointer('mouseMove', x, y)
      await window.smoke.pointer('mouseDown', x, y)
      await window.smoke.pointer('mouseUp', x, y)
    }
    viewport().scrollTop -= 300
    await sleep(150)
    const before = viewport().scrollTop
    const count = () => { scrolls++ }
    let scrolls = 0
    viewport().addEventListener('scroll', count)
    await click('Revisit the saved question')
    await until('inline question did not open', () => !!element.querySelector('.bot-thread-row [type=radio]:not([inert] *)'))
    await sleep(350)
    const strip = () => element.querySelector('[role=tablist][aria-label="Side panel tabs"]')
    const reading = () => document.getElementById(strip()?.querySelector('[aria-selected=true]')?.getAttribute('aria-controls') ?? '')
    if (strip() || !element.querySelector('[aria-label="Bot details"]')) throw new Error('Answer navigated away from the row')
    await click('Open thread')
    await until('missing worker conversation or composer', () => Boolean(reading()?.textContent?.includes('The release checks passed') && reading()?.querySelector('textarea[placeholder="Ask anything…"]') && reading()?.querySelector('input[type=radio]')))
    await sleep(350)
    await window.smoke.capture('bot-chat-thread')
    await emit('A later response while reading the saved question')
    await sleep(350)
    await click('Details')
    await sleep(350)
    viewport().removeEventListener('scroll', count)
    if (scrolls || viewport().scrollTop !== before) throw new Error('Bot chat: task drill-in moved the conversation')
    console.warn(JSON.stringify({ botChatDeepLink: { target, linked, coldPaged: true, scrolls } }))
    const human = page()!.messages.find((message) => message.content === 'Human request 05')!
    flushSync(() => root.render(null))
    chatEnabled = false
    openDetails = false
    await router.navigate({ to: '/bots/$botId', params: { botId: id }, search: { message: human.seq }, hash: '' })
    mount()
    const user = () => element.querySelector<HTMLElement>(`[data-message-seq="${human.seq}"]`)
    await until('standard transcript message target was not revealed', () => Boolean(user()?.textContent?.includes('Human request 05')))
    await sleep(450)
    const inView = () => {
      const box = user()!.getBoundingClientRect()
      const view = viewport().getBoundingClientRect()
      return box.top >= view.top && box.bottom <= view.bottom
    }
    if (!inView()) {
      await window.smoke.paint('session-message-before-check')
      console.warn(JSON.stringify({ transcriptJumpFailure: { seq: human.seq, bounds: user()!.getBoundingClientRect().toJSON(), viewport: viewport().getBoundingClientRect().toJSON(), scrollTop: viewport().scrollTop, scrollHeight: viewport().scrollHeight } }))
      throw new Error('Standard transcript message jump missed its target')
    }
    viewport().scrollTop = viewport().scrollHeight
    await click('Jump to: Human request 05')
    await sleep(100)
    if (!inView()) throw new Error('Repeated outline jump missed its already revealed target')
    const box = user()!.getBoundingClientRect()
    const paint = await window.smoke.paint('session-message-outline-jump', { x: box.x, y: box.y, width: box.width, height: box.height })
    if (paint.contrast < 60 || paint.inkPixels < 20) throw new Error('Standard transcript target was not painted')
    console.warn(JSON.stringify({ transcriptJump: { seq: human.seq, messageAndRepeatedOutline: true, paint } }))
    // The real bot page under the app's title row: the name pill is the bot's
    // details button, as on iOS, in a Local and a Cloud workspace and in a group.
    flushSync(() => root.render(null))
    const group: Bot = { ...bot, id: 'paint-room', kind: 'group', name: 'Paint Room', members: [id] }
    client.setQueryData(botsQuery.queryKey, [bot, group])
    const app = createRouter({
      routeTree: shell.addChildren([BotRoute.update({ id: '/bots/$botId', path: '/bots/$botId', getParentRoute: () => shell } as never)]),
      history: createMemoryHistory({ initialEntries: [`/bots/${id}`] }),
    })
    const pill = () => document.querySelector<HTMLButtonElement>('#titlebar-slot button')
    const shown = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect()
      return Boolean(box?.width && !node!.closest('[inert]') && node!.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)))
    }
    const botDetails = () => document.querySelector('[role="tablist"][aria-label="Bot details"]')
    const exerciseTabs = async (mode: string) => {
      const card = () => element.querySelector('.panel-card')!.getBoundingClientRect()
      const tabs = [...botDetails()!.querySelectorAll('svg')]
      const log = paragraph('Bot response 19')!.closest<HTMLElement>('.overflow-y-auto')!
      log.scrollTop = Math.max(1, (log.scrollHeight - log.clientHeight) / 2)
      await sleep(200)
      if (log.scrollTop <= 0) throw new Error('Left chat must already be scrolled')
      const chatTop = log.scrollTop
      const initial = card()
      const widths = tabs.map((tab) => tab.getBoundingClientRect().width)
      if (initial.width !== 520 || widths.length !== 4 || widths.some((width) => width < 12)) throw new Error('Missing icons or wrong width ' + [initial.width, ...widths])
      let moved = 0
      const track = () => { moved++ }
      log.addEventListener('scroll', track)
      const frames = async (state: string) => {
        for (const theme of ['light', 'dark']) {
          document.documentElement.classList.toggle('dark', theme === 'dark')
          await sleep(250)
          await window.smoke.capture(`details-${mode}-${state}-${theme}`)
        }
        document.documentElement.classList.remove('dark')
      }
      for (const label of [botDetails()!.querySelector('[aria-label="Tasks"]')!, element.querySelector('[data-worker] span')!]) {
        const box = label.getBoundingClientRect()
        await window.smoke.pointer('mouseMove', Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2))
        await sleep(230)
        if (document.querySelector('[role=tooltip]')) throw new Error('A visible Details label showed a redundant tooltip')
      }
      await window.smoke.pointer('mouseMove', 2, 2)
      await frames('rest')
      const resize = () => element.querySelector<HTMLElement>('[aria-label="Resize side panel"]')
      const waiting = 'Revisit the saved question'
      await click(waiting)
      await sleep(350)
      if (!botDetails() || strip()) throw new Error('Inline answer opened a tab')
      await click('Open thread')
      await until('missing worker in the active tab', () => Boolean(reading()?.textContent?.includes('The release checks passed') && reading()?.querySelector('input[type=radio]')))
      await sleep(450)
      const tab = strip()?.querySelector('[aria-selected=true]')
      const composer = reading()?.querySelector<HTMLTextAreaElement>('textarea[placeholder="Ask anything…"]')
      if (!tab || !client.getQueryData(keys.sessionMessages(worker)) || tab.textContent !== waiting || !composer || !shown(resize()) || botDetails() || element.querySelectorAll('.panel-card').length !== 1) {
        throw new Error('Expected one native split with the worker tab, resize handle and composer')
      }
      const list = botThreadsQuery(id).queryKey
      const snapshot = client.getQueryData(list)!
      const own = snapshot.threads.find((row) => row.id === worker)!.questions![0]
      const forwarded: SessionEvent = {
        ...own, session_id: id, permission: {
          ...own.permission!, id: 'approval', questions: [{ id: 'timing', question: 'When should I publish the report?' }],
        },
      }
      client.setQueryData(list, { ...snapshot, threads: snapshot.threads.map((row) => row.id === worker ? { ...row, questions: [own, forwarded] } : row) })
      const questions = () => [...reading()!.querySelectorAll('legend')].map((item) => item.textContent)
      await until('Coordinator question missing from the worker', () => questions().includes('When should I publish the report?'))
      if (questions().filter((text) => text === 'Where should I run the final test?').length !== 1) throw new Error('Expected one worker question')
      client.setQueryData(list, { ...snapshot, threads: snapshot.threads.map((row) => row.id === worker ? { ...row, section: 'resolved', questions: [] } : row) })
      await until('A finished worker still showed its unanswered form', () => !questions().length)
      await frames('retired-question')
      client.setQueryData(list, snapshot)
      await until('Active worker question did not return', () => questions().length === 1)
      const split = card().width
      await frames('thread')
      resize()!.focus()
      await window.smoke.key('Left')
      await until('resize did not widen the thread', () => card().width > split)
      await sleep(450)
      const resized = card().width
      await click('Expand side panel')
      await until('full view did not replace the split', () => !resize() && card().width > resized)
      await frames('expanded')
      const expanded = card().width
      await click('Exit full view')
      await until('resized split did not return', () => shown(resize()) && card().width === resized)
      if (!reading()?.contains(composer)) throw new Error('Expand remounted the worker')
      const draft = 'Run the ' + mode + ' checks'
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, draft)
      composer.dispatchEvent(new Event('input', { bubbles: true }))
      await click('New tab')
      await until('new tab was not selected', () => Boolean(reading()?.querySelector('[role=combobox]')))
      await click('Files')
      await until('files and worker did not share the strip', () => strip()?.querySelector('[aria-selected=true]')?.textContent === 'Files')
      await click(waiting)
      await until('worker draft did not survive a tab switch', () => reading()?.contains(composer) === true && composer.value === draft)
      await frames('files')
      await click('Close Files')
      const details = async (expected = 'Tasks') => {
        await click('Details')
        await until('Bot details did not return', () => shown(botDetails()) && card().width === 520)
        await sleep(430)
        const active = botDetails()?.querySelector('[aria-selected=true]')?.getAttribute('aria-label')
        if (active !== expected) throw new Error(`Expected Details to restore ${expected}, got ${active}`)
      }
      await details()
      await click(waiting)
      await sleep(320)
      await click('Open thread')
      await until('existing worker tab was not selected', () => reading()?.contains(composer) === true)
      if (strip()?.querySelectorAll('[role=tab]').length !== 1) throw new Error('Duplicate worker tab')
      for (const [name, title] of [['Working', 'Review overnight results'], ['Resolved', 'Publish test summary'], ['Resolved', 'Compare deployment options']]) {
        await details()
        if (name !== 'Working') await click(name)
        await sleep(320)
        await click(title)
        await until(name + ' did not open the worker directly', () => Boolean(reading()?.textContent?.includes('Worker report for ' + title)))
      }
      if (strip()?.querySelectorAll('[role=tab]').length !== 4) throw new Error('Other worker tabs were lost')
      await exerciseTabWidths(strip()!, resize()!, frames)
      await click('Close Compare deployment options')
      await until('closing the selected worker did not reveal its neighbour', () => Boolean(reading()?.textContent?.includes('Worker report for Publish test summary')))
      await details()
      const saved = { id: 'release-checks', title: 'Release checklist', kind: 'artifact' as const, in_library: true, entry_path: 'index.html', updated_at: bot.updated_at }
      const unsaved = { ...saved, id: 'report', title: 'Test coverage report', in_library: false }
      const chart = { id: 'widget:20', title: 'Check duration', updated_at: bot.updated_at, widget: {
        title: 'Check duration', widget_code: '<svg viewBox="0 0 300 140"><path d="M8 99 Q60 15 150 80 T292 40" fill="none" stroke="#518fdc" stroke-width="4"/></svg>',
      } }
      const fetchOriginal = window.fetch
      window.fetch = async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname
        if (path === `/v1/bots/${id}/artifacts`) return Response.json({ items: [saved, chart] })
        if (path === '/v1/loops') return Response.json({ loops: [] })
        if (path === `/v1/apps/${saved.id}`) return Response.json({ app: saved })
        if (path === `/v1/apps/${unsaved.id}`) return Response.json({ app: unsaved })
        if (path === `/v1/apps/${saved.id}/ticket`) return Response.json({ app_id: saved.id, ticket: 'ticket', entry_path: saved.entry_path })
        if (path === `/app-content/${saved.id}/index.html`) return new Response('<h2>Release checklist</h2><label><input type="checkbox" checked> Run tests</label>')
        return fetchOriginal(input, init)
      }
      try {
        await click('Artifacts', botDetails()!)
        for (const [kind, title] of [['widget', chart.title], ['app', saved.title]]) {
          await click(title)
          const preview = () => document.querySelector(`[role=dialog][aria-label="${title}"]`)
          await until(title + ' did not open in Quick Look', () => !!preview()?.querySelector('iframe'))
          if (botDetails()?.querySelector('[aria-selected=true]')?.getAttribute('aria-label') !== 'Artifacts') throw new Error('Preview replaced Details')
          await frames('preview-' + kind)
          await click('Open in SidePanel', preview()!)
          await until(title + ' did not open in the active SidePanel tab', () => Boolean(reading()?.querySelector(`iframe[title="${title}"]`)))
          if (botDetails() || !shown(resize()) || strip()?.querySelector('[aria-selected=true]')?.textContent !== title) {
            throw new Error(title + ' bypassed the standard tab strip')
          }
          await frames(kind)
          if (kind === 'widget') await details('Artifacts')
        }
        await click(waiting, strip()!)
        await until('Worker did not return', () => reading()?.contains(composer) === true)
        const events = keys.sessionEvents(worker)
        const previous = client.getQueryData<SessionEvent[]>(events) ?? []
        client.setQueryData<SessionEvent[]>(events, [...previous, {
          session_id: worker, seq: 80, type: 'artifact', at: bot.updated_at,
          artifact: { kind: 'app', presented: true, app: saved },
        }, {
          session_id: worker, seq: 81, type: 'artifact', at: bot.updated_at,
          artifact: { kind: 'app', presented: true, app: unsaved },
        }])
        await until('Missing chat artifact actions', () => !!reading()?.querySelector('[aria-label="Save to Artifacts"]') && !!reading()?.textContent?.includes('Install App'))
        reading()!.querySelector('[aria-label="Save to Artifacts"]')!.scrollIntoView({ block: 'nearest' })
        await frames('deliverables')
        await click('Open', reading()!)
        await until('Worker artifact missed its existing tab', () => strip()?.querySelector('[aria-selected=true]')?.textContent === saved.title)
        if (strip()?.querySelectorAll('[role=tab]').length !== 5) throw new Error('Worker duplicated the saved app')
        client.setQueryData(events, previous)
        await details('Artifacts')
        await frames('return-artifacts')
        for (const name of ['Routines', 'Identity']) {
          await click(name, botDetails()!)
          await click('Side Panel')
          await until('Side Panel did not return to the app', () => strip()?.querySelector('[aria-selected=true]')?.textContent === saved.title)
          await details(name)
          await frames('return-' + name.toLowerCase())
        }
        await click('Tasks', botDetails()!)
      } finally {
        window.fetch = fetchOriginal
      }
      log.removeEventListener('scroll', track)
      if (moved || chatTop !== log.scrollTop) throw new Error('Selecting a thread moved chat')
      console.warn(JSON.stringify({ splitWidths: { mode, resting: initial.width, split, resized, expanded, window: innerWidth, icons: widths, scrolls: moved, chatTop } }))
    }
    const toggle = async (mode: 'local' | 'cloud', entry: Bot) => {
      const { name, kind } = entry
      const label = mode + '-' + kind
      const details = kind === 'bot' ? botDetails : () => document.querySelector(`[aria-label="Remove ${bot.name}"]`)
      await window.smoke.pointer('mouseMove', 2, 2)
      await until(`${label} pill missing`, () => pill()?.textContent === name)
      const button = pill()!
      const box = button.getBoundingClientRect()
      const x = Math.round(box.x + box.width / 2)
      const y = Math.round(box.y + box.height / 2)
      const resting = getComputedStyle(button).backgroundColor
      if (button.getAttribute('aria-label') !== `${name} details` || button.getAttribute('aria-expanded') !== 'false' || getComputedStyle(button).cursor !== 'pointer' || getComputedStyle(button).getPropertyValue('-webkit-app-region') !== 'no-drag' || !button.contains(document.elementFromPoint(x, y)) || shown(details())) {
        throw new Error(`Bot chat: ${label} pill is not an uncovered, clickable, closed details button`)
      }
      await window.smoke.pointer('mouseMove', x, y)
      await until(`${label} pill has no hover state`, () => getComputedStyle(button).backgroundColor !== resting)
      await sleep(200)
      const hover = getComputedStyle(button).backgroundColor
      await window.smoke.pointer('mouseDown', x, y)
      await window.smoke.pointer('mouseUp', x, y)
      await until(`${label} pill click did not open its details`, () => pill()?.getAttribute('aria-expanded') === 'true' && shown(details()))
      await sleep(450)
      await window.smoke.capture(`bot-pill-${label}-open`)
      if (kind === 'bot') await exerciseTabs(mode)
      pill()!.focus()
      await window.smoke.key('Enter')
      await until(`${label} pill Enter did not close its details`, () => pill()?.getAttribute('aria-expanded') === 'false' && !shown(details()))
      if (kind === 'bot') await exercisePanelControls(label)
      return { label, resting, hover }
    }
    const previousMode = apiServerMode()
    try {
      mount(app)
      const pills = [await toggle('local', bot)]
      await app.navigate({ to: '/bots/$botId', params: { botId: group.id } })
      pills.push(await toggle('local', group))
      flushSync(() => root.render(null))
      await exerciseBotArrivals(client, group, () => mount(app), until)
      flushSync(() => root.render(null))
      setApiServerMode('cloud')
      await app.navigate({ to: '/bots/$botId', params: { botId: id } })
      mount(app)
      pills.push(await toggle('cloud', bot))
      console.warn(JSON.stringify({ botPill: pills }))
    } finally {
      setApiServerMode(previousMode)
    }
  } finally {
    root.unmount()
    client.clear()
    element.remove()
    setApiAuthToken(backend, previousToken)
    setApiBaseUrl(previousBase)
  }
  await exerciseHistoryHydration()
}
