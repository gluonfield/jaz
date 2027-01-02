import { BotChat } from '@/components/bots/BotChat'
import { ThreadView } from '@/components/session/ThreadView'
import type { Bot, ChatMessage, SessionEvent, SessionMessages } from '@/lib/api/types'
import { outbox } from '@/lib/outbox'
import { keys } from '@/lib/query/keys'
import { historyPage } from '../historyPage'
import { atRest, client, element, inPaint, mount, pinned, rowsOf, rowWith, unmount, until } from './threadStage'

// The real thread view over a backend that records a send only when the
// scenario lets the send's request through.
const bot: Bot = { id: 'bot', kind: 'bot', name: 'Paint Bot', avatar: { shape: 'circle', color: 'blue' }, unread: false, status: 'idle', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' }
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString()
const said = (seq: number, role: 'user' | 'assistant', content: string): ChatMessage => ({
  seq, role, content, created_at: at(seq), from_user: role === 'user' || undefined, blocks: [{ type: 'text', text: content }],
})
type Backend = SessionMessages['session']['backend']
const histories = new Map<string, SessionMessages>()
function store(id: string, messages: ChatMessage[], events: SessionEvent[] = [], backend: Backend = id === 'cloud' ? 'cloud' : undefined) {
  const head = Math.max(...messages.map(({ seq }) => seq), ...events.map(({ seq = 0 }) => seq))
  const { history_view: _view, ...page } = historyPage(head, 1)
  histories.set(id, {
    session: { id, slug: id, backend, source_type: id === bot.id ? 'bot' : undefined, runtime: 'acp', status: 'idle', created_at: at(0), updated_at: at(head) },
    messages, events, ...page,
  } as SessionMessages)
}
const reply = (seq: number, text: string): SessionEvent => ({ seq, session_id: bot.id, at: at(seq), type: 'room_message', room_message: { speaker: 'bot', bot_id: bot.id, name: bot.name, text } })
const conversation = Array.from({ length: 16 }, (_, index) => said(index + 2, index % 2 ? 'assistant' : 'user', `Message ${index + 2} `.repeat(index % 2 ? 12 : 3).trim()))
const pageOfMessages = (id: string, start: number, length = 200) => Array.from({ length }, (_, i) => {
  const seq = start + i
  return said(seq, id === bot.id || seq % 2 ? 'user' : 'assistant', seq === 1 || seq === 399 ? 'Same message' : `History ${seq}`)
})

let stream: ReadableStreamDefaultController<Uint8Array> | undefined
const emit = (frame: string) => stream!.enqueue(new TextEncoder().encode(frame + '\n\n'))
let receipt = Promise.withResolvers<void>()
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  if (url.pathname.endsWith('/uploads/presign')) {
    return Response.json({ input_id: 'attachment-1', relpath: 'notes.txt', object_key: 'notes', put_url: location.origin + '/upload', content_type: 'text/plain' })
  }
  if (url.pathname === '/upload') return new Response(null)
  if (url.pathname.endsWith('/uploads/commit')) return Response.json({ attachment: { id: 'attachment-1', name: 'notes.txt', mime_type: 'text/plain' } })
  const thread = url.pathname.match(/^\/v1\/(?:threads|sessions)\/([^/]+)(\/.*)?$/)
  const history = thread && histories.get(thread[1])
  if (thread && thread[2] === '/events') {
    return new Response(new ReadableStream({
      start(controller) {
        stream = controller
        if (thread[1] === 'thread' || thread[1] === bot.id) emit(': live')
      },
    }), { headers: { 'X-Jaz-Swarm': 'false' } })
  }
  if (thread && history && thread[2] === '/messages') {
    const revision = url.searchParams.get('history_revision')
    if (revision && Number(revision) !== history.history_revision) return Response.json({}, { status: 409 })
    if (Number(url.searchParams.get('after_seq')) === history.replay_cursor) return new Response(null, { status: 304 })
    const before = Number(url.searchParams.get('before_seq'))
    if (before) {
      const messages = pageOfMessages(thread[1], 1, before - 1)
      return Response.json({ ...history, oldest_seq: 1, has_earlier: false, messages, events: [] })
    }
    return Response.json(history)
  }
  if (thread && history && thread[2] === '/attachments') {
    const file = (init?.body as FormData).get('file') as File
    return Response.json({ id: 'attachment-1', name: file.name, mime_type: 'text/plain', size: file.size })
  }
  if (thread && history && thread[2] === '/turns') {
    const turn = JSON.parse(String(init?.body))
    await receipt.promise
    const seq = (history.latest_event_seq ?? 0) + 1
    const blocks = [{ type: 'text' as const, text: turn.text }, ...(turn.attachment_ids ?? []).map((id: string) => ({ type: 'attachment' as const, id, name: 'notes.txt', mime_type: 'text/plain' }))]
    store(history.session.id, [...history.messages, { ...said(seq, 'user', turn.text), created_at: new Date().toISOString(), client_message_id: turn.client_request_id, blocks }], history.events, history.session.backend)
    return Response.json({ queued: false, replayed: false, turn: { id: `turn-${seq}` } })
  }
  if (thread && thread[2] === '/outbox') return Response.json([])
  if (thread && thread[2] === '/queue') return Response.json({ queue: [], pending_steers: [] })
  return Response.json({ error: 'not found' }, { status: 404 })
}

const open = (id: string, revealAll = false) => mount(id, <ThreadView sessionId={id} chat={id === bot.id ? (view) => <BotChat {...view} bot={bot} bots={[bot]} newBot={false} revealAll={revealAll || view.revealAll} /> : undefined} />)

const moving = () => rowsOf().getAnimations({ subtree: true }).length
const motionOf = (animation: Animation) => [...new Set((animation.effect as KeyframeEffect).getKeyframes().flatMap((keyframe) => Object.keys(keyframe).filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key))))].sort()

// Sample the first layout and the animation at fixed intervals, even when
// Electron only paints a couple of frames. Let it finish at its own pace.
function sample(animation: Animation, read: () => number) {
  const time = animation.currentTime
  const duration = Number(animation.effect!.getComputedTiming().activeDuration)
  const path = [read()]
  for (let step = 1; step <= 12; step++) {
    animation.currentTime = duration * step / 12
    path.push(read())
  }
  animation.currentTime = time
  return path
}

// Observe the first layout with the new row, after the thread has pinned it.
async function arrival(text: string, anchor: HTMLElement, trigger: () => void) {
  const before = await atRest(anchor, 3)
  const row = await new Promise<HTMLElement>((resolve) => {
    const observer = new ResizeObserver(() => {
      const row = rowWith(text)
      if (!row) return
      observer.disconnect()
      resolve(row)
    })
    observer.observe(rowsOf())
    trigger()
  })
  const entrance = row.getAnimations()
  const glides = rowsOf().getAnimations()
  const path = glides.length ? sample(glides[0], () => Math.round(before - anchor.getBoundingClientRect().top)) : []
  const opacity = entrance.length ? sample(entrance[0], () => Number(getComputedStyle(row).opacity)) : []
  await Promise.all([...entrance, ...glides].map((animation) => animation.finished))
  return { row, path, opacity, entrance: entrance.map(motionOf), glides: glides.length, pinned: pinned() }
}

async function incoming(id: string) {
  const cloud = id === 'cloud'
  const publish = (message: ChatMessage) => {
    const history = histories.get(id)!
    const head = history.replay_cursor + 1
    histories.set(id, { ...history, messages: [message], ...historyPage(head) })
    const event = { session_id: id, at: message.created_at, type: cloud ? 'session' : 'assistant', seq: cloud ? head : 0 }
    emit(`data: ${JSON.stringify(event)}`)
  }
  const chat = id === bot.id
  const initial = chat ? [said(2, 'user', 'Hello bot')] : conversation
  store(id, initial)
  Object.assign(histories.get(id)!, historyPage(70, 1))
  stream = undefined
  open(id)
  await until('history did not open', () => stream && rowWith(initial.at(-1)!.content))
  if (!chat) {
    // The marker can arrive before the history request it follows completes.
    publish(said(cloud ? 71 : 18, 'assistant', 'While away'))
    emit(': live')
  }
  const anchor = await until('history did not settle', () => rowWith(chat ? 'Hello bot' : 'While away'))
  const replay = await inPaint(moving)
  const message = said(cloud ? 72 : 19, 'user', 'release latest')
  if (cloud) message.client_message_id = 'remote-device'
  else if (!chat) message.from_user = false
  const { row, ...record } = await arrival(message.content, anchor, () => publish(message))
  if (chat) {
    const response = reply(72, 'Done')
    const { row: _reply, ...botReply } = await arrival('Done', row, () => emit(`data: ${JSON.stringify(response)}`))
    return { replay, ...record, botReply }
  }
  const followup = said(message.seq + 1, 'user', 'And the notes')
  const stacked = await arrival(followup.content, row, () => publish(followup))
  const viewport = rowsOf().closest<HTMLElement>('.overflow-y-auto')!
  viewport.scrollTop = 300
  await until('following did not pause', () => !pinned())
  const top = await atRest(anchor, 2)
  publish(said(followup.seq + 1, 'assistant', 'While reading'))
  await until('remote reply did not arrive', () => rowWith('While reading'))
  const reading = await inPaint(() => ({
    unchanged: anchor.getBoundingClientRect().top === top,
    glides: rowsOf().getAnimations().length,
    repeated: row.getAnimations().length,
  }))
  return { replay, ...record, stacked: { glides: stacked.glides, entrance: stacked.entrance, pinned: stacked.pinned }, reading }
}

function pasteFile() {
  const input = element.querySelector<HTMLTextAreaElement>('textarea')!
  const files = new DataTransfer()
  files.items.add(new File(['Quarterly numbers'], 'notes.txt', { type: 'text/plain' }))
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }))
}

function compose(text: string) {
  const input = element.querySelector<HTMLTextAreaElement>('textarea')!
  input.focus()
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  return until('send button did not enable', () => element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]:enabled'))
}

function track(anchor: HTMLElement) {
  const viewport = rowsOf().closest<HTMLElement>('.overflow-y-auto')!
  const position = () => [viewport.scrollTop, anchor.getBoundingClientRect().top, anchor.isConnected && pinned()] as const
  const frames = [position()]
  const capture = async (done: () => boolean) => {
    const deadline = performance.now() + 4000
    do {
      frames.push(await inPaint(position))
      if (performance.now() > deadline) throw new Error('Thread did not settle')
    } while (!done())
  }
  return { viewport, frames, position, capture }
}

// A status change must not move a pinned log. A late image above the
// last message must not move it a second time during an arrival either.
async function follow(id: string, backend: Backend) {
  const picture = (height: number) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="${height}"/>`)
  const messages = Array.from({ length: 30 }, (_, i) => said(i + 1, id === bot.id || i % 2 === 0 ? 'user' : 'assistant', `Earlier ${i}`))
  messages.push(said(31, 'user', `![preview](${picture(40)})`))
  const events: SessionEvent[] = id === bot.id ? [] : [{
    seq: 32, session_id: id, at: at(32), type: 'acp_thought', acp: { id, thought: 'Checking earlier work' },
  }]
  messages.push(said(33, id === bot.id ? 'user' : 'assistant', 'Last message'))
  store(id, messages, events, backend)
  const history = histories.get(id)!
  stream = undefined
  open(id)
  const anchor = await until('history did not open', () => stream && rowWith('Last message'))
  const rows = rowsOf()
  const preview = rows.querySelector<HTMLImageElement>('img[alt="preview"]')!
  await preview.decode()
  await atRest(anchor, 3)
  const { frames, position, capture } = track(anchor)
  const working = () => !!rows.querySelector('[role="status"]')
  const update = (status: 'idle' | 'running', message?: ChatMessage) => {
    const seq = history.replay_cursor + 1
    Object.assign(history, historyPage(seq, 1))
    history.session.status = status
    if (message) history.messages.push(message)
    emit(`data: ${JSON.stringify({ session_id: id, at: at(seq), type: backend === 'cloud' ? 'session' : 'assistant', seq: backend === 'cloud' ? seq : 0 })}`)
  }
  update('running')
  await capture(working)
  update('idle')
  await capture(() => !working())
  const still = frames.splice(0)
  frames.push(position())
  update('running', said(history.replay_cursor + 1, 'user', 'Live update'))
  await capture(() => working() && !!rowWith('Live update'))
  preview.src = picture(160)
  await capture(() => preview.naturalHeight === 160)
  update('idle')
  await capture(() => !working() && !rows.getAnimations().length)
  const live = frames.splice(0)
  const sendDraft = async (text: string, expected: string) => {
    const button = await compose(text)
    await atRest(anchor, 8)
    receipt = Promise.withResolvers<void>()
    frames.push(position())
    button.click()
    await capture(() => !!outbox(id).length && rows.textContent.includes(expected))
    receipt.resolve()
    await capture(() => !outbox(id).length && !working() && !rows.getAnimations().length)
    return frames.splice(0)
  }
  const send = await sendDraft(Array.from({ length: 8 }, (_, i) => `Follow up ${i}`).join('\n'), 'Follow up 7')
  // Follow the recent send directly, with no timestamp between the two rows.
  pasteFile()
  const file = await sendDraft('', 'notes.txt')
  return { still, live, send, file, connected: anchor.isConnected }
}

// A revision during a live turn invalidates the delta. Completing the new
// snapshot back to the old cursor also fetches a page of earlier messages.
async function refresh(id: string, revealAll = false) {
  const chat = id === bot.id
  const messages = pageOfMessages(id, 200)
  const events: SessionEvent[] = chat ? [
    { seq: 395, session_id: id, at: at(395), type: 'artifact',
      artifact: { kind: 'artifact', presented: true, artifact: { title: 'Chart', widget_code: '<div style="height:320px"></div>' } } },
    reply(398, '**Recent** reply'),
  ] : []
  store(id, messages, events)
  const history = histories.get(id)!
  Object.assign(history, historyPage(399, 200, true))
  stream = undefined
  open(id, revealAll)
  const anchor = await until('history did not open', () => stream && rowWith('Same message'))
  const rows = rowsOf()
  const widget = rows.querySelector('iframe')
  if (chat) await until('widget did not settle', () => widget && widget.offsetHeight >= 320)
  await atRest(anchor, 4)
  const first = rows.firstElementChild
  const { viewport, frames, capture } = track(anchor)
  const response = reply(400, 'Delayed reply')
  // The reply can stream first or arrive in the snapshot itself.
  if (chat && !revealAll) {
    emit(`data: ${JSON.stringify(response)}`)
    await capture(() => !!rowWith('Delayed reply') && !rows.getAnimations().length)
  }
  const replyFrame = frames.length - 1
  history.messages.shift()
  Object.assign(history, historyPage(400, 201, true), { history_revision: 2 })
  if (chat) history.events.push(response)
  else history.messages.push(said(400, 'assistant', 'Delayed reply'))
  emit(`data: ${JSON.stringify({ session_id: id, type: 'assistant', seq: 0 })}`)
  await capture(() => client.getQueryData<SessionMessages>(keys.sessionMessages(id))?.oldest_seq === 1 && !!rowWith('Delayed reply'))
  const replayed = revealAll ? rowWith('History 2')!.getAnimations().length : 0
  await capture(() => !rows.getAnimations().length)
  const expanded = rows.firstElementChild !== first
  if (!revealAll) {
    viewport.scrollTop = 0
    await until('older rows did not appear on scroll', () => rows.firstElementChild !== first)
  }
  return { frames, replyFrame, replayed, kept: !chat || widget?.isConnected, expanded, revealAll }
}

async function finishTurn() {
  const id = 'thread'
  const part = (seq: number, assistant_phase: 'commentary' | 'final_answer', content: string): SessionEvent => ({
    session_id: id, seq, at: at(seq), type: 'acp_message', content, acp: { id, assistant_phase },
  })
  store(id, [...conversation, said(18, 'user', 'Check')], [
    part(19, 'commentary', 'Checking the results.'),
    { session_id: id, seq: 20, at: at(20), type: 'acp_thought', acp: { id, thought: 'Find the report' } },
    { session_id: id, seq: 21, at: at(21), type: 'acp_tool', acp: { id, tool_calls: [{ id: 'read', title: 'Read report' }] } },
    part(22, 'final_answer', 'Complete'),
  ])
  const history = histories.get(id)!
  history.session.status = 'running'
  open(id)
  const answer = await until('answer did not open', () => [...element.querySelectorAll('p')].find((p) => p.textContent === 'Complete'))
  await atRest(answer, 5)
  const { frames, capture } = track(answer)
  // Keep real paints and resize observers, but step the spring at 60 Hz
  // even when the offscreen renderer skips frames on a busy runner.
  const request = window.requestAnimationFrame
  const times = new WeakMap<FrameRequestCallback, number>()
  window.requestAnimationFrame = (callback) => {
    const next = (times.get(callback) ?? performance.now()) + 1000 / 60
    times.set(callback, next)
    return request(() => callback(next))
  }
  try {
    history.session.status = 'idle'
    emit(`data: ${JSON.stringify({ session_id: id, type: 'acp', seq: 23, at: at(23), acp: { id, state: 'idle' } })}`)
    await capture(() => rowsOf().textContent.includes('Worked for') && frames.at(-1)![0] < frames[0][0])
    await capture(() => frames.length >= 6 && frames.slice(-5).every(([scroll]) => scroll === frames.at(-1)![0]))
    return frames
  } finally {
    window.requestAnimationFrame = request
  }
}

async function exercise(id: string, earlier: string, previous: string) {
  open(id)
  await until('history did not open', () => rowWith(previous))
  const opened = await inPaint(moving)
  await atRest(rowWith(previous)!, 3)
  const history = client.getQueryData<SessionMessages>(keys.sessionMessages(id))!
  // Page in yesterday's chat so the first visible message keeps its group and spacing.
  const older = { ...said(1, 'user', earlier), created_at: '2026-11-30T10:00:00Z' }
  const viewport = rowsOf().closest<HTMLElement>('.overflow-y-auto')!
  viewport.scrollTop = 0
  client.setQueryData(keys.sessionMessages(id), { ...history, messages: [older, ...history.messages] })
  await until('older history did not page in', () => rowWith(earlier))
  const paged = await inPaint(moving)
  viewport.scrollTop = viewport.scrollHeight
  await until('history did not return to the bottom', pinned)

  pasteFile()
  const text = `Sent to ${id}`
  const button = await compose(text)
  const anchor = rowWith(previous)!
  receipt = Promise.withResolvers<void>()
  const { row: sent, path, entrance, glides } = await arrival(text, anchor, () => button.click())
  const file = sent.querySelector('[title="notes.txt"]')
  const height = sent.offsetHeight
  const sending = { entrance, glides, pinned: pinned(), file: Boolean(file) }

  receipt.resolve()
  await until('the send never settled', () => {
    const saved = client.getQueryData<SessionMessages>(keys.sessionMessages(id))?.messages.some((message) => message.content === text)
    return saved && !outbox(id).length && !sent.querySelector('[role="status"]')
  })
  const settled = await inPaint(() => ({
    sameRow: rowWith(text) === sent,
    sameHeight: sent.offsetHeight === height,
    sameFile: Boolean(file?.isConnected),
    row: sent.getAnimations().length,
    glides: rowsOf().getAnimations().length,
    pinned: pinned(),
  }))

  open(id)
  await until('the thread did not reopen', () => rowWith(text))
  return { opened, paged, sending, path, settled, reopened: await inPaint(moving) }
}

declare global {
  interface Window {
    scenario: () => Promise<unknown>
  }
}

window.scenario = async () => {
  store('thread', conversation)
  store(bot.id, [], [reply(3, 'Hello there')])
  const thread = await exercise('thread', 'Earlier message', 'Message 17 '.repeat(12).trim())
  const chat = await exercise(bot.id, 'Earlier bot message', 'Hello there')
  const room = await incoming(bot.id)
  const local = await incoming('local')
  const cloud = await incoming('cloud')
  const following = []
  for (const backend of [undefined, 'cloud'] as const) {
    following.push(await follow('thread', backend), await follow(bot.id, backend))
  }
  const refreshed = [await refresh(bot.id), await refresh(bot.id, true), await refresh('thread')]
  const fold = await finishTurn()
  unmount()
  return { thread, bot: chat, room, local, cloud, following, refreshed, fold }
}
