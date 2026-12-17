// The launcher window's Electron bridge and a backend in the page, installed
// before any app module reads them. Records what the launcher asked for.
const canvas = document.createElement('canvas')
canvas.width = 40
canvas.height = 30
canvas.getContext('2d')!.fillRect(0, 0, 20, 15)
const capture = canvas.toDataURL('image/png').split(',')[1]

type Rect = { x: number; y: number; width: number; height: number }
export const launcher = { hidden: 0, opened: [] as string[], carried: false, glass: [] as (Rect | null)[], cancels: 0 }

window.jaz = {
  apiBaseUrl: 'https://launcher.invalid',
  localEnabled: true,
  windowKind: 'launcher',
  hideLauncher: () => void launcher.hidden++,
  placeLauncherGlass: (rect: Rect | null) => void launcher.glass.push(rect),
  onLauncherShown: () => () => {},
  openInMain: (path: string) => void launcher.opened.push(path),
  captureScreenRect: async () => ({ ok: true, data: capture }),
  dictation: {
    availability: async () => ({ available: true }),
    start: async () => {},
    stop: async () => {},
    cancel: async () => void launcher.cancels++,
    onEvent: () => () => {},
  },
} as unknown as Window['jaz']

const reasoning = { status: 'ready', efforts: ['low', 'high'] }
const replies: Record<string, unknown> = {
  'GET /v1/settings/agents': { providers: [], agents: ['claude'], acp: { claude: { enabled: true, model: 'opus' } }, acp_auth: { claude: { ready: true } } },
  'GET /v1/acp/agents/claude/models': { default_model: 'opus', models: [{ value: 'opus', label: 'Opus', reasoning }] },
  'GET /v1/settings/voice': { provider: 'openai', providers: [] },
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
  const reply = replies[`${method} ${url.pathname}`]
  if (reply) return Response.json(reply)
  if (method === 'GET') return Response.json({ error: 'not found' }, { status: 404 })
  if (init?.body instanceof FormData) return Response.json({ id: 'a1', name: 'screenshot.png', mime_type: 'image/png' })
  return Response.json({ queued: false, replayed: false, turn: { id: 't1' } })
}
