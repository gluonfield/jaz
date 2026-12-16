import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { BotsPanel } from '@/components/bots/BotsPanel'
import type { Bot } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

// The real Bots panel at the sidebar's default width with three pinned bots
// side by side: one busy, one idle and one waiting on the person.
const bot = (id: string, pinned: number, extra: Partial<Bot> = {}): Bot => ({
  id,
  kind: 'bot',
  name: `Bot ${id}`,
  avatar: { shape: 'circle', color: 'blue' },
  pinned,
  unread: false,
  status: 'idle',
  updated_at: '2026-12-16T00:00:00Z',
  ...extra,
})
const bots = [bot('a', 1, { status: 'running' }), bot('b', 2), bot('c', 3, { waiting: true })]

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
client.setQueryData(keys.bots, bots)

const root = createRootRoute({
  component: () => (
    <aside className="flex h-screen flex-col" style={{ width: 257 }}>
      <BotsPanel mobile={false} />
    </aside>
  ),
})
const router = createRouter({
  routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/bots/$botId' })]),
  history: createMemoryHistory({ initialEntries: ['/bots/c'] }),
})

createRoot(document.body).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
)

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const tiles = () => [...document.querySelectorAll<HTMLAnchorElement>('[data-pins] a')]
const opens = (element: Element | null) => element?.closest('a')?.getAttribute('href') ?? null

// Which bot every point on each tile, inside its rounded corners, opens frame
// after frame for at least `ms`, and until the busy face's clock has written it
// ten poses, however slowly a loaded machine draws them.
async function sample(ms: number) {
  while (tiles().length < bots.length) await frame()
  let poses = 0
  const moves = new MutationObserver((changes) => {
    poses += changes.length
  })
  moves.observe(tiles()[0].querySelector('[data-face="body"]')!, { attributeFilter: ['transform'] })
  const strays = new Set<string>()
  const start = performance.now()
  while (performance.now() - start < ms || (poses < 10 && performance.now() - start < 10_000)) {
    for (const tile of tiles()) {
      const box = tile.getBoundingClientRect()
      for (let x = box.left + 4; x < box.right - 4; x += 4) {
        for (let y = box.top + 4; y < box.bottom - 4; y += 4) {
          const hit = document.elementFromPoint(x, y)
          if (opens(hit) !== tile.getAttribute('href')) strays.add(`${tile.getAttribute('href')} -> ${opens(hit)}`)
        }
      }
    }
    await frame()
  }
  moves.disconnect()
  return { strays: [...strays], moving: poses >= 10 }
}

// A point on the right of a bot's face, where a person might click it.
function face(index: number) {
  const box = tiles()[index].querySelector('svg')!.getBoundingClientRect()
  return { x: Math.round(box.left + box.width * 0.7), y: Math.round(box.top + box.height / 2) }
}

async function path() {
  await frame()
  await frame()
  return router.state.location.pathname
}

Object.assign(window, { sample, face, path })
