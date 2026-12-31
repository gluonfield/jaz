import type { Bot } from '@/lib/api/types'
import type { DictationEvent } from '@shared/dictation'

// The launcher window's Electron bridge and a backend in the page, installed
// before any app module reads them. Records what the launcher asked for.
const canvas = document.createElement('canvas')
canvas.width = 40
canvas.height = 30
canvas.getContext('2d')!.fillRect(0, 0, 20, 15)
const capture = canvas.toDataURL('image/png').split(',')[1]

type Rect = { x: number; y: number; width: number; height: number }
type DictationListener = (id: string, event: DictationEvent) => void
const dictationListeners = new Set<DictationListener>()
let activeDictationId = ''
export const launcher = {
  hidden: 0,
  opened: [] as string[],
  carried: false,
  glass: [] as (Rect | null)[],
  cancels: 0,
  posts: [] as string[],
  turn: null as { text: string; attachment_ids?: string[] } | null,
  emitDictation: (event: DictationEvent) => {
    for (const listener of dictationListeners) listener(activeDictationId, event)
  },
}

window.jaz = {
  apiBaseUrl: 'https://launcher.invalid',
  localEnabled: true,
  windowKind: 'launcher',
  hideLauncher: () => void launcher.hidden++,
  placeLauncherGlass: (rect: Rect | null) => void launcher.glass.push(rect),
  onLauncherShown: () => () => {},
  openInMain: (path: string, state?: { startVoice?: boolean }) => void launcher.opened.push(state?.startVoice ? `${path} in voice` : path),
  captureScreenRect: async () => ({ ok: true, data: capture }),
  dictation: {
    availability: async () => ({ available: true }),
    start: async (id: string) => {
      activeDictationId = id
    },
    stop: async () => {},
    cancel: async () => {
      activeDictationId = ''
      launcher.cancels++
    },
    onEvent: (listener: DictationListener) => {
      dictationListeners.add(listener)
      return () => {
        dictationListeners.delete(listener)
      }
    },
  },
} as unknown as Window['jaz']

const reasoning = { status: 'ready', efforts: ['low', 'high'] }
// A pinned group, five pinned bots and two more, last active on these days.
const bot = (id: string, name: string, avatar: Bot['avatar'], day: number, pinned?: number): Bot => ({
  id,
  kind: 'bot',
  name,
  avatar,
  pinned,
  unread: false,
  status: 'idle',
  updated_at: `2026-12-${day}T00:00:00Z`,
})
const bots = [
  { ...bot('g1', 'Founders', { shape: 'blob', color: 'teal' }, 17, 1), kind: 'group', members: ['b1', 'b2'] },
  bot('b1', 'Prime', { shape: 'circle', color: 'white' }, 10, 2),
  bot('b2', 'Jaz AGI', { shape: 'cloud', color: 'amber' }, 11, 3),
  bot('b3', 'Ideas Exploring', { shape: 'circle', color: 'blue' }, 12, 4),
  bot('b4', 'Thompson Problem', { shape: 'triangle', color: 'green' }, 13, 5),
  bot('b5', 'Sync Bot', { shape: 'pill', color: 'amber' }, 16, 6),
  bot('b6', 'Manufacturing Bot', { shape: 'hex', color: 'pink' }, 14),
  bot('b7', 'CAS soft', { shape: 'squircle', color: 'blue' }, 15),
]
const replies: Record<string, unknown> = {
  'GET /v1/settings/agents': { providers: [], agents: ['claude'], acp: { claude: { enabled: true, model: 'opus' } }, acp_auth: { claude: { ready: true } } },
  'GET /v1/acp/agents/claude/models': { default_model: 'opus', models: [{ value: 'opus', label: 'Opus', reasoning }] },
  'GET /v1/settings/voice': { provider: 'openai', providers: [{ id: 'openai', available: true }] },
  'GET /v1/bots': { bots },
  'POST /v1/threads': { id: 's1', slug: 's1', runtime: 'acp', status: 'idle', created_at: '2026-12-17T00:00:00Z', updated_at: '2026-12-17T00:00:00Z' },
}

async function carries(body: unknown): Promise<boolean> {
  if (typeof body === 'string') return body.includes(capture)
  if (!(body instanceof FormData)) return false
  const files = [...body.values()].filter((value) => value instanceof File)
  const sent = await Promise.all(files.map(async (file) => new Uint8Array(await file.arrayBuffer()).toBase64()))
  return sent.includes(capture)
}

const fetchPage = window.fetch
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  if (!url.protocol.startsWith('http')) return fetchPage(input, init)
  const method = init?.method ?? 'GET'
  if (await carries(init?.body)) launcher.carried = true
  if (method !== 'GET') launcher.posts.push(`${method} ${url.pathname}`)
  if (url.pathname.endsWith('/turns')) launcher.turn = JSON.parse(String(init?.body))
  const reply = replies[`${method} ${url.pathname}`]
  if (reply) return Response.json(reply)
  if (method === 'GET') return Response.json({ error: 'not found' }, { status: 404 })
  if (init?.body instanceof FormData) return Response.json({ id: 'a1', name: 'screenshot.png', mime_type: 'image/png' })
  return Response.json({ queued: false, replayed: false, turn: { id: 't1' } })
}
