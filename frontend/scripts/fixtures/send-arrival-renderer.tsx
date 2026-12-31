import { BotChat } from '@/components/bots/BotChat'
import { ThreadView } from '@/components/session/ThreadView'
import type { Bot, ChatMessage, SessionEvent, SessionMessages } from '@/lib/api/types'
import { outbox } from '@/lib/outbox'
import { keys } from '@/lib/query/keys'
import { historyPage } from '../historyPage'
import { atRest, client, element, inPaint, mount, pinned, rowsOf, rowWith, unmount, until } from './threadStage'

// The real thread view, as a regular thread with a long history and as a bot's
// short chat, over a backend that lives in the page: it records a send only
// when the scenario lets the send's request through.
const bot: Bot = { id: 'bot', kind: 'bot', name: 'Paint Bot', avatar: { shape: 'circle', color: 'blue' }, unread: false, status: 'idle', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' }
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString()
const said = (seq: number, role: 'user' | 'assistant', content: string): ChatMessage => ({
  seq, role, content, created_at: at(seq), from_user: role === 'user' || undefined, blocks: [{ type: 'text', text: content }],
})
const histories = new Map<string, SessionMessages>()
function store(id: string, messages: ChatMessage[], events: SessionEvent[] = []) {
  const head = Math.max(...messages.map(({ seq }) => seq), ...events.map(({ seq = 0 }) => seq))
  const { history_view: _view, ...page } = historyPage(head, 1)
  histories.set(id, {
    session: { id, slug: id, backend: id === 'cloud' ? 'cloud' : 'local', source_type: id === bot.id ? 'bot' : undefined, runtime: 'acp', status: 'idle', created_at: at(0), updated_at: at(head) },
    messages, events, ...page,
  } as SessionMessages)
}
const reply = (seq: number, text: string): SessionEvent => ({ seq, session_id: bot.id, at: at(seq), type: 'room_message', room_message: { speaker: 'bot', bot_id: bot.id, name: bot.name, text } })
const conversation = Array.from({ length: 16 }, (_, index) => said(index + 2, index % 2 ? 'assistant' : 'user', `Message ${index + 2} `.repeat(index % 2 ? 12 : 3).trim()))

let stream: ReadableStreamDefaultController<Uint8Array> | undefined
const emit = (frame: string) => stream!.enqueue(new TextEncoder().encode(frame + '\n\n'))
let receipt = Promise.withResolvers<void>()
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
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
  if (thread && history && thread[2] === '/messages') return Response.json(history)
  if (thread && history && thread[2] === '/attachments') {
    const file = (init?.body as FormData).get('file') as File
    return Response.json({ id: 'attachment-1', name: file.name, mime_type: 'text/plain', size: file.size })
  }
  if (thread && history && thread[2] === '/turns') {
    const turn = JSON.parse(String(init?.body))
    await receipt.promise
    const seq = (history.latest_event_seq ?? 0) + 1
    const blocks = [{ type: 'text' as const, text: turn.text }, ...(turn.attachment_ids ?? []).map((id: string) => ({ type: 'attachment' as const, id, name: 'notes.txt', mime_type: 'text/plain' }))]
    store(history.session.id, [...history.messages, { ...said(seq, 'user', turn.text), created_at: new Date().toISOString(), client_message_id: turn.client_request_id, blocks }], history.events)
    return Response.json({ queued: false, replayed: false, turn: { id: `turn-${seq}` } })
  }
  if (thread && thread[2] === '/outbox') return Response.json([])
  if (thread && thread[2] === '/queue') return Response.json({ queue: [], pending_steers: [] })
  return Response.json({ error: 'not found' }, { status: 404 })
}

const open = (id: string) => mount(id, <ThreadView sessionId={id} chat={id === bot.id ? (view) => <BotChat {...view} bot={bot} bots={[bot]} newBot={false} /> : undefined} />)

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

async function exercise(id: string, earlier: string, previous: string) {
  open(id)
  await until('history did not open', () => rowWith(previous))
  const opened = await inPaint(moving)
  await atRest(rowWith(previous)!, 3)
  const history = client.getQueryData<SessionMessages>(keys.sessionMessages(id))!
  // Page in yesterday's chat so the first visible message keeps its group and spacing.
  const older = { ...said(1, 'user', earlier), created_at: '2026-11-30T10:00:00Z' }
  client.setQueryData(keys.sessionMessages(id), { ...history, messages: [older, ...history.messages] })
  await until('older history did not page in', () => rowWith(earlier))
  const paged = await inPaint(moving)

  const input = element.querySelector<HTMLTextAreaElement>('textarea')!
  const files = new DataTransfer()
  files.items.add(new File(['Quarterly numbers'], 'notes.txt', { type: 'text/plain' }))
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }))
  const text = `Sent to ${id}`
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  const button = await until('the file did not upload', () => element.querySelector<HTMLButtonElement>('button[aria-label="Send message"]:enabled'))
  const anchor = rowWith(previous)!
  receipt = Promise.withResolvers<void>()
  const { row: sent, path, entrance, glides } = await arrival(text, anchor, () => button.click())
  const file = sent.querySelector('[title="notes.txt"]')
  const sending = { entrance, glides, pinned: pinned(), file: Boolean(file) }

  receipt.resolve()
  await until('the send never settled', () => {
    const saved = client.getQueryData<SessionMessages>(keys.sessionMessages(id))?.messages.some((message) => message.content === text)
    return saved && !outbox(id).length && !sent.querySelector('[role="status"]')
  })
  const settled = await inPaint(() => ({
    sameRow: rowWith(text) === sent,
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
  unmount()
  return { thread, bot: chat, room, local, cloud }
}
