import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, type AnyRouter } from '@tanstack/react-router'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { BotChat } from '@/components/bots/BotChat'
import { BotDetails } from '@/components/bots/BotDetails'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'
import { ThreadView } from '@/components/session/ThreadView'
import { ToastProvider } from '@/components/ui/toast'
import { apiBaseUrl, apiServerMode, cachedApiAuthToken, setApiAuthToken, setApiBaseUrl, setApiServerMode } from '@/lib/api/client'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { botsQuery } from '@/lib/api/bots'
import type { Bot, SessionEvent, SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { TitlebarActionsOutlet, TitlebarProvider, TitlebarSlotOutlet } from '@/lib/titlebar'
import { SidePanelSlot } from '@/lib/sidePanelSlot'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { Route as BotRoute } from '@/routes/bots.$botId'
import { captureBubble, exerciseBotArrivals } from './bot-arrivals'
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
    return <TitlebarProvider><BrowserWorkspace><SidePanelStateProvider>
      <ThreadView sessionId={id} message={message} openDetails={openDetails} details={(view) => <BotDetails bot={bot} focusName={false} {...view} />} chat={chatEnabled ? (view) => <BotChat {...view} bot={bot} bots={[bot]} newBot={false} /> : undefined} />
    </SidePanelStateProvider></BrowserWorkspace></TitlebarProvider>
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
  const mount = (current: AnyRouter = router) => flushSync(() => root.render(<StrictMode><StrictProbe /><QueryClientProvider client={client}><ToastProvider><VoiceProvider><SidePanelSlot.Provider value={{ slot, row: element }}><RouterProvider router={current} /></SidePanelSlot.Provider></VoiceProvider></ToastProvider></QueryClientProvider></StrictMode>))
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
    const click = async (label: string) => {
      const find = () => [...document.querySelectorAll<HTMLElement>('button,a')].find((node) => node.textContent?.trim().startsWith(label))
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
    if (element.querySelector('.bot-worker-view')) throw new Error('Answer navigated away from the row')
    await click('Open thread')
    const reading = () => element.querySelector('.bot-worker-view')
    await until('missing worker conversation or composer', () => Boolean(reading()?.textContent?.includes('The release checks passed') && reading()?.querySelector('textarea, [contenteditable=true]') && reading()?.querySelector('input[type=radio]')))
    await sleep(350)
    await window.smoke.capture('bot-chat-thread')
    await emit('A later response while reading the saved question')
    await sleep(350)
    await click('Back')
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
    content.style.display = 'flex'
    client.setQueryData(botsQuery.queryKey, [bot, group])
    const shell = createRootRoute({
      component: () => <TitlebarProvider>
        <div className="relative flex min-w-0 flex-1 overflow-hidden bg-bg sm:mr-2 sm:mb-2 sm:rounded-[14px] sm:shadow-[var(--shadow-raised)] sm:[--titlebar-height:2.5rem]">
          <div className="titlebar-drag absolute inset-x-0 top-0 z-shell flex h-10 items-center pr-3 pl-2 bg-gradient-to-b from-bg from-60% to-transparent">
            <div id="titlebar-slot" className="relative z-shell ml-3 flex min-w-0 flex-1 items-center gap-1.5"><TitlebarSlotOutlet /></div>
            <div id="titlebar-actions" className="relative z-shell ml-auto flex min-w-0 items-center gap-1.5"><TitlebarActionsOutlet /></div>
          </div>
          <main className="min-w-0 flex-1 overflow-y-auto bg-bg pt-[var(--titlebar-height,0px)]"><BrowserWorkspace><SidePanelStateProvider><Outlet /></SidePanelStateProvider></BrowserWorkspace></main>
        </div>
      </TitlebarProvider>,
    })
    const app = createRouter({
      routeTree: shell.addChildren([BotRoute.update({ id: '/bots/$botId', path: '/bots/$botId', getParentRoute: () => shell } as never)]),
      history: createMemoryHistory({ initialEntries: [`/bots/${id}`] }),
    })
    const pill = () => document.querySelector<HTMLButtonElement>('#titlebar-slot button')
    const shown = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect()
      return Boolean(box?.width && !node!.closest('[inert]') && node!.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)))
    }
    const toggle = async (label: string, name: string, details: () => Element | null | undefined) => {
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
      if (label.endsWith('-bot')) {
        const mode = label.split('-')[0]
        const card = () => element.querySelector('.bot-drawer .panel-card')!.getBoundingClientRect()
        const tabs = [...botDetails()!.querySelectorAll('svg')]
        const list = element.querySelector<HTMLElement>('[role=tabpanel]')!
        const thread = element.querySelector<HTMLElement>('[data-worker]')!
        const log = paragraph('Bot response 19')!.closest<HTMLElement>('.overflow-y-auto')!
        log.scrollTop = Math.max(1, (log.scrollHeight - log.clientHeight) / 2)
        await sleep(200)
        if (log.scrollTop <= 0) throw new Error('Left chat must already be scrolled')
        const chatWidth = log.clientWidth
        const chatTop = log.scrollTop
        const listTop = list.scrollTop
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
        await frames('rest')
        await click('Revisit the saved question')
        await sleep(350)
        await click('Open thread')
        await until('missing direct thread', () => Boolean(reading()?.textContent?.includes('The release checks passed') && reading()?.querySelector('input[type=radio]')))
        await sleep(380)
        const expanded = card()
        if (expanded.right !== initial.right || expanded.width !== innerWidth / 2 || log.clientWidth !== chatWidth || !reading()?.querySelector('a[href="/sessions/' + worker + '"]')) throw new Error('Unexpected expansion ' + [expanded.right,initial.right,expanded.width,innerWidth,log.clientWidth,chatWidth,reading()?.querySelector('a')?.href])
        await frames('thread')
        await click('Back')
        await sleep(350)
        if (card().width !== 520 || document.activeElement !== thread || moved || list.scrollTop !== listTop || log.scrollTop !== chatTop) throw new Error('Lost position or focus ' + [card().width, document.activeElement?.tagName, moved, list.scrollTop, listTop,log.scrollTop,chatTop])
        await click('Revisit the saved question')
        await sleep(320)
        for (const [name, title] of [['Working', 'Review overnight results'], ['Resolved', 'Publish test summary'], ['Stopped', 'Compare deployment options']]) {
          if (name !== 'Working') await click(name)
          await sleep(320)
          await click(title)
          await until(name + ' did not open the worker directly', () => Boolean(reading()?.textContent?.includes('Worker report for ' + title)))
          await sleep(310)
          await click('Back')
          await sleep(310)
          if (!document.activeElement?.textContent?.startsWith(title)) throw new Error('Lost ' + name + ' focus')
        }
        log.removeEventListener('scroll', track)
        if (moved || chatTop !== log.scrollTop) throw new Error('Selecting a thread moved chat')
        console.warn(JSON.stringify({ splitWidths: { mode, resting:initial.width, expanded:expanded.width, window:innerWidth, icons:widths, scrolls:moved, chatTop } }))
      }
      pill()!.focus()
      await window.smoke.key('Enter')
      await until(`${label} pill Enter did not close its details`, () => pill()?.getAttribute('aria-expanded') === 'false' && !shown(details()))
      return { label, resting, hover }
    }
    const botDetails = () => document.querySelector('[role="tablist"][aria-label="Bot details"]')
    const previousMode = apiServerMode()
    try {
      mount(app)
      const pills = [await toggle('local-bot', bot.name, botDetails)]
      await app.navigate({ to: '/bots/$botId', params: { botId: group.id } })
      pills.push(await toggle('local-group', group.name, () => document.querySelector(`[aria-label="Remove ${bot.name}"]`)))
      flushSync(() => root.render(null))
      await exerciseBotArrivals(client, group, () => mount(app), until)
      flushSync(() => root.render(null))
      setApiServerMode('cloud')
      await app.navigate({ to: '/bots/$botId', params: { botId: id } })
      mount(app)
      pills.push(await toggle('cloud-bot', bot.name, botDetails))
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
