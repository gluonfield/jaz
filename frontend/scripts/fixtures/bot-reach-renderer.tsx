import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { BotDetails } from '@/components/bots/BotDetails'
import { BotsPanel } from '@/components/bots/BotsPanel'
import { SHOW_LENGTH } from '@/components/bots/faceShow'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanel } from '@/components/session/SidePanel'
import { SidePanelDrawer } from '@/components/session/SidePanelDrawer'
import { SidePanelStateProvider, useSidePanelState } from '@/components/session/SidePanelState'
import type { BotListEntry } from '@/lib/api/bots'
import type { BotShape, Session } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

// Live bot faces where the app shows them: pinned tiles and rows in the Bots
// panel at the narrowest width that still fits three tiles a row, and a busy
// bot's face in its details beside it. Their clock stands still so `sweep` can
// step it through every pose.
let now = 0
const draw = window.requestAnimationFrame.bind(window)
performance.now = () => now
window.requestAnimationFrame = (callback) => draw(() => callback(now))

const bot = (id: string, shape: BotShape, extra: Partial<BotListEntry>): BotListEntry => ({
  id,
  kind: 'bot',
  name: `Bot ${id}`,
  avatar: { shape, color: 'blue' },
  unread: false,
  status: 'running',
  updated_at: '2026-12-16T00:00:00Z',
  ...extra,
})
// The first tile row runs along the panel's top, with busy faces at both its
// sides and between them an idle one about to cheer; below, a face waits on the
// person against the panel's left side.
const bots = [
  bot('a', 'squircle', { pinned: 1 }),
  bot('b', 'circle', { pinned: 2, status: 'idle' }),
  bot('c', 'drop', { pinned: 3 }),
  bot('d', 'hex', { pinned: 4, waiting: true }),
  bot('e', 'triangle', { pinned: 5 }),
  bot('f', 'pill', {}),
  bot('g', 'cloud', { waiting: true }),
]
const busy = bots[2]
const session = { id: busy.id } as Session

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
client.setQueryData(keys.bots, bots)

function Details() {
  const panel = useSidePanelState(busy.id, { startOpen: true, followBrowser: false })
  return (
    <SidePanelDrawer panel={panel} isMobile={false}>
      <SidePanel
        session={session}
        panel={panel}
        canvas={() => null}
        newTab={null}
        subagents={[]}
        spawnedThreads={[]}
        working
        asking={false}
        sideChatEvents={[]}
        onSendSideChat={async () => {}}
        overview={<BotDetails bot={busy} focusName={false} working threads={[]} subagents={[]} />}
        overviewLabel="Details"
      />
    </SidePanelDrawer>
  )
}

const root = createRootRoute({
  component: () => (
    <div className="flex h-screen">
      <aside className="flex h-screen shrink-0 flex-col" style={{ width: 248 }}>
        <BotsPanel mobile={false} />
      </aside>
      <div className="flex-1" />
      <Details />
    </div>
  ),
})
const router = createRouter({
  routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/bots/$botId' })]),
  history: createMemoryHistory({ initialEntries: ['/bots/c'] }),
})

createRoot(document.body).render(
  <QueryClientProvider client={client}>
    <SidePanelStateProvider>
      <BrowserWorkspace>
        <RouterProvider router={router} />
      </BrowserWorkspace>
    </SidePanelStateProvider>
  </QueryClientProvider>,
)

const frame = () => new Promise((resolve) => draw(resolve))
const faces = () => [...document.querySelectorAll<SVGSVGElement>('svg:has([data-mark])')]
const face = (svg: SVGSVGElement) => svg.closest('a')?.getAttribute('href') ?? 'details'

type Box = [left: number, top: number, right: number, bottom: number]

// The screen box of every part a face paints, widened by its stroke; marks
// count only while they show, and the glint never leaves the body's mask.
function painted(svg: SVGSVGElement): Box[] {
  const parts = svg.querySelectorAll<SVGGraphicsElement>('[data-face="body"] > g:first-child > *, [data-face="eye"], [data-mark]:not([data-mark="glint"])')
  return [...parts].filter((part) => !part.dataset.mark || Number(part.getAttribute('opacity')) > 0).map((part) => {
    const { left, top, right, bottom } = part.getBoundingClientRect()
    const style = getComputedStyle(part)
    const matrix = part.getScreenCTM()!
    const scale = style.vectorEffect === 'non-scaling-stroke' ? 1 : Math.hypot(matrix.a, matrix.b)
    const half = style.stroke === 'none' ? 0 : (parseFloat(style.strokeWidth) / 2) * scale
    return [left - half, top - half, right + half, bottom + half]
  })
}

// Where a face can paint: inside the window and every box around it, its own
// included, that clips what overflows it.
function room(svg: SVGSVGElement): Box {
  const box: Box = [0, 0, innerWidth, innerHeight]
  for (let element: Element | null = svg; element; element = element.parentElement) {
    const style = getComputedStyle(element)
    const { left, top } = element.getBoundingClientRect()
    const inner = { left: left + element.clientLeft, top: top + element.clientTop, right: left + element.clientLeft + element.clientWidth, bottom: top + element.clientTop + element.clientHeight }
    if (style.overflowX !== 'visible') {
      box[0] = Math.max(box[0], inner.left)
      box[2] = Math.min(box[2], inner.right)
    }
    if (style.overflowY !== 'visible') {
      box[1] = Math.max(box[1], inner.top)
      box[3] = Math.min(box[3], inner.bottom)
    }
  }
  return box
}

// Waits for every face, then has the idle one finish its work.
async function ready() {
  while (faces().length < bots.length + 1) await frame()
  client.setQueryData(keys.bots, bots.map((entry) => (entry.status === 'idle' ? { ...entry, celebrate: 'done' } : entry)))
}

// Once the details face has grown under its held hover, steps the clock
// through a busy face's whole show, which also holds a waiting face's ring and
// a cheer, recording how far any face ever painted past what holds it, on each
// side in pixels, and which faces never left their own box.
async function sweep() {
  const button = document.querySelector('[aria-label="Change face"]')!
  await Promise.all(button.getAnimations().map((animation) => animation.finished))
  // Take over the next frame so every pose runs through the real animation
  // callbacks and layout without waiting for a compositor refresh per sample.
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  window.requestAnimationFrame = (callback) => {
    frames.set(++next, callback)
    return next
  }
  window.cancelAnimationFrame = (id) => { frames.delete(id) }
  await frame()
  const cut: Record<string, Box> = {}
  const still = new Set(faces().map(face))
  for (let time = 0; time <= SHOW_LENGTH; time += 1 / 30) {
    now = time * 1000
    for (const [id, callback] of [...frames]) {
      if (frames.delete(id)) callback(now)
    }
    for (const svg of faces()) {
      const [left, top, right, bottom] = room(svg)
      const own = svg.getBoundingClientRect()
      const worst = (cut[face(svg)] ??= [0, 0, 0, 0])
      for (const part of painted(svg)) {
        const past = [left - part[0], top - part[1], part[2] - right, part[3] - bottom]
        past.forEach((value, side) => (worst[side] = Math.max(worst[side], Math.round(value * 10) / 10)))
        if (part[0] < own.left || part[1] < own.top || part[2] > own.right || part[3] > own.bottom) still.delete(face(svg))
      }
    }
  }
  return { cut, still: [...still], scale: getComputedStyle(button).scale }
}

Object.assign(window, { ready, sweep })
