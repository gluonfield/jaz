import { BotChat } from '@/components/bots/BotChat'
import { ThreadView } from '@/components/session/ThreadView'
import { apiBaseUrl, setApiAuthToken } from '@/lib/api/client'
import type { ACPEvent, Bot, SessionEvent } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { historyPage } from '../historyPage'
import { client, element, frame, inPaint, mount, pinned, show, unmount, until } from './threadStage'

// The real thread view, pinned to its end, over threads whose replies show
// images. An image loads only after the thread has been drawn without it.
const bot: Bot = { id: 'bot', kind: 'bot', name: 'Chart Bot', avatar: { shape: 'circle', color: 'blue' }, unread: false, status: 'idle', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' }
const at = (second: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, second)).toISOString()
const LONG = 'The chart has many parts. '.repeat(60).trim()
const reply = (id: string, seq: number, key: string, content: string): SessionEvent => ({
  seq, session_id: id, type: 'acp_message', at: at(seq), projection_key: `acp_message:${key}`, projection_op: 'append', content,
  acp: { id, slug: id, agent: 'codex', session_id: 'acp', state: 'running' } as ACPEvent,
})
const says = (seq: number, text: string): SessionEvent => ({ seq, session_id: bot.id, at: at(seq), type: 'room_message', room_message: { speaker: 'bot', bot_id: bot.id, name: bot.name, text } })

// What the server holds: a history as it was first asked for, then everything
// recorded since, which a stream replays before it goes live.
type Thread = { status: string; head: number; events: SessionEvent[]; stream?: ReadableStreamDefaultController<Uint8Array> }
const threads = new Map<string, Thread>()
const store = (id: string, status: string, events: SessionEvent[]) => threads.set(id, { status, head: events.at(-1)!.seq!, events })
const encoder = new TextEncoder()
const line = (event: SessionEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
function record(id: string, event: SessionEvent) {
  const thread = threads.get(id)!
  thread.events.push(event)
  thread.stream?.enqueue(line(event))
}

let grants = 0
let granting = true
window.fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  const [, id, route] = url.pathname.match(/^\/v1\/(?:threads|sessions)\/([^/]+)(\/.*)$/) ?? []
  const thread = threads.get(id)
  if (thread && route === '/messages') {
    const { history_view: _view, ...page } = historyPage(thread.head, 1)
    const words = 'Draw the chart'
    return Response.json({
      session: { id, slug: id, runtime: 'acp', status: thread.status, created_at: at(0), updated_at: at(thread.head), runtime_ref: { agent: 'codex', cwd: '/work' } },
      acp_state: thread.status,
      messages: [{ seq: 1, role: 'user', content: words, created_at: at(1), from_user: true, blocks: [{ type: 'text', text: words }] }],
      events: thread.events.filter(({ seq }) => seq! <= thread.head),
      ...page,
    })
  }
  if (thread && route === '/events') {
    const after = Number(url.searchParams.get('after_seq'))
    return new Response(new ReadableStream({
      start(controller) {
        thread.stream = controller
        for (const event of thread.events) if (event.seq! > after) controller.enqueue(line(event))
        controller.enqueue(encoder.encode(': live\n\n'))
      },
    }), { headers: { 'X-Jaz-Swarm': 'false' } })
  }
  if (route === '/file/grant') return granting ? Response.json({ token: `grant-${++grants}` }) : Response.json({ error: 'restarting' }, { status: 503 })
  if (route === '/outbox') return Response.json([])
  if (route === '/queue') return Response.json({ queue: [], pending_steers: [] })
  return Response.json({ error: 'not found' }, { status: 404 })
}

const requested: string[] = []
let hold: Promise<void> | undefined

declare global {
  interface Window {
    scenario: () => Promise<unknown>
    picture: (path: string) => Promise<void>
  }
}

window.picture = async (path) => {
  requested.push(path)
  await hold
  for (let drawn = 0; drawn < 4; drawn++) await frame()
}

const view = (id: string) => <ThreadView key={id} sessionId={id} chat={id === bot.id ? (chat) => <BotChat {...chat} bot={bot} bots={[bot]} newBot={false} /> : undefined} />
const rows = () => [...element.querySelectorAll<HTMLElement>('[data-markdown-root] p')]
const loaded = () => [...element.querySelectorAll('img')].every((image) => image.complete && image.naturalWidth > 0)

// How many different things `read` finds, frame by frame, from the first frame
// it finds one until `frames` have shown every image loaded.
async function places(read: () => number | string | undefined, frames = 25) {
  const seen = new Set<number | string>()
  const deadline = performance.now() + 4000
  for (let shown = 0; shown < frames;) {
    if (performance.now() > deadline) throw new Error(`never came to rest: ${element.innerText.slice(-200)}`)
    const place = await inPaint(read)
    if (place === undefined) continue
    seen.add(place)
    if (loaded()) shown++
  }
  return seen.size
}
// The thread's last row keeps its place above the composer while the thread is
// pinned, whatever happens above it; a row above an image keeps it only when
// the image has room from the start.
const bottom = (row?: Element) => row && Math.round(row.getBoundingClientRect().bottom)
const foot = (frames?: number) => places(() => bottom(rows().at(-1)), frames)
const above = () => places(() => bottom(rows().find(({ textContent }) => textContent === LONG)))
// Both ends of what the thread shows, so that text growing anywhere moves one.
const ends = () => places(() => {
  const first = element.querySelector('[data-markdown-root]')
  return first ? `${Math.round(first.getBoundingClientRect().top)} ${bottom(rows().at(-1))}` : undefined
})

const arrived = (id: string, seq: number) => until(`event ${seq} never arrived`, () => client.getQueryData<SessionEvent[]>(keys.sessionEvents(id))?.some((event) => event.seq === seq))

window.scenario = async () => {
  setApiAuthToken(apiBaseUrl(), 'token')
  store('chart', 'idle', [reply('chart', 2, 'a', `${LONG}\n\n![Chart](chart.png)`)])
  store('other', 'idle', [reply('other', 2, 'a', LONG)])
  store('widget', 'idle', [reply('widget', 2, 'a', LONG), { seq: 3, session_id: 'widget', type: 'artifact', at: at(3), artifact: { kind: 'artifact', artifact: { title: 'Tall widget', widget_code: '<div style="height:640px">Widget</div>' } } } as SessionEvent])
  store('working', 'running', [reply('working', 2, 'a', LONG)])
  store(bot.id, 'idle', [says(2, LONG), says(3, '![Chart](/work/bot.png)'), says(4, 'The chart is ready.')])
  const visit = async (id: string) => {
    show(id, view(id))
    return foot()
  }

  mount('chart', view('chart'))
  const opened = await foot()
  await visit('other')
  show('chart', view('chart'))
  const [again, kept] = await Promise.all([foot(), above()])
  // A widget moves the rows above it only as it takes each height it reports,
  // and one drawn again starts at the height it last had.
  const drawWidget = async () => {
    await visit('other')
    show('widget', view('widget'))
    const moves = new Set<string>()
    const heights: string[] = []
    await places(() => {
      const height = element.querySelector('iframe')?.style.height ?? ''
      moves.add(`${bottom(rows().at(-1))} ${height}`)
      if (heights.at(-1) !== height) heights.push(height)
      return height
    })
    return { steps: moves.size === new Set(heights).size, heights }
  }
  const first = await drawWidget()
  const second = await drawWidget()
  const widget = { steps: first.steps && second.steps, kept: second.heights[0] === first.heights.at(-1) }
  const thread = { opened, again, kept, widget }

  const botOpened = await visit(bot.id)
  await visit('other')
  record(bot.id, says(5, 'Here is one more.'))
  show(bot.id, view(bot.id))
  const botAgain = await foot()
  let arrival: Animation | undefined
  const started = (event: AnimationEvent) => {
    if (!(event.target instanceof HTMLElement) || event.target.textContent?.includes('And one that is new.') !== true) return
    arrival = event.target.getAnimations().find((animation) => animation instanceof CSSAnimation && animation.animationName === event.animationName)
    arrival?.pause()
  }
  element.addEventListener('animationstart', started)
  record(bot.id, says(6, 'And one that is new.'))
  await until('the new message did not animate', () => arrival)
  element.removeEventListener('animationstart', started)
  const path = new Set<number>()
  for (let frame = 0; frame < 25; frame++) {
    arrival!.currentTime = Number(arrival!.effect!.getTiming().duration) * frame / 24
    path.add(await inPaint(() => bottom(rows().at(-1))!))
  }
  arrival!.finish()
  const chat = { opened: botOpened, again: botAgain, arrives: path.size > 3 }

  // Away while the agent worked on: what it wrote is replayed on return.
  await visit('working')
  await visit('other')
  record('working', reply('working', 3, 'a', ` ${'It grew while nobody watched. '.repeat(30).trim()}`))
  record('working', reply('working', 4, 'b', LONG))
  record('working', reply('working', 5, 'c', 'Nearly done.'))
  show('working', view('working'))
  await until('the missed reply never came', () => rows().at(-1)?.textContent === 'Nearly done.')
  const missed = await ends()

  // An image loads above words the agent has already written after it.
  const gate = Promise.withResolvers<void>()
  hold = gate.promise
  record('working', reply('working', 6, 'd', 'Drawing it.'))
  await arrived('working', 6)
  record('working', reply('working', 7, 'd', '\n\n![Second](second.png)\n\nThe second chart is ready.'))
  const ready = () => rows().at(-1)!.textContent === 'The second chart is ready.'
  await until('the words after the image never came', ready)
  const latest = rows().at(-1)!
  let top = NaN
  for (let still = 0; still < 10;) {
    const next = await inPaint(() => latest.getBoundingClientRect().top)
    still = next === top ? still + 1 : 0
    top = next
  }
  gate.resolve()
  hold = undefined
  const image = await foot(40)

  // Its grant is renewed, then cannot be: the image on screen stays.
  const before = requested.length
  await client.invalidateQueries({ queryKey: ['session-file-grant'] })
  granting = false
  await client.invalidateQueries({ queryKey: ['session-file-grant'] })
  granting = true
  const renewed = { places: await foot(), requests: requested.length - before, images: element.querySelectorAll('img').length }

  // The connection drops; what it missed comes in one piece.
  threads.get('working')!.stream!.close()
  threads.get('working')!.stream = undefined
  record('working', reply('working', 8, 'e', LONG))
  record('working', reply('working', 9, 'f', 'All done.'))
  await until('the thread never reconnected', () => rows().at(-1)?.textContent === 'All done.')
  const reconnected = await ends()
  const working = { missed, image, renewed, reconnected, pinned: pinned() }
  unmount()
  return { thread, chat, working }
}
