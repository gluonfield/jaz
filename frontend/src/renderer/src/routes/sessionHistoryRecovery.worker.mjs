import { createElement } from 'react'
import { mock } from 'bun:test'
import { renderToString } from 'react-dom/server'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'

const storage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
}
globalThis.window = {
  location: new globalThis.URL('http://localhost'),
  localStorage: storage,
  matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  addEventListener: () => {},
}
globalThis.localStorage = storage
globalThis.sessionStorage = storage
globalThis.document = {
  addEventListener: () => {},
  compatMode: 'CSS1Compat',
  documentElement: {
    classList: { toggle: () => {}, contains: () => false },
    style: { setProperty: () => {}, removeProperty: () => {} },
  },
}
globalThis.fetch = async () => new globalThis.Response(null, { status: 503 })
const reactDOM = await import('react-dom')
mock.module('react-dom', () => ({ ...reactDOM, createPortal: (children) => children }))
mock.module('@/lib/connection', () => ({
  useBackendChange: () => {},
  useIsCloud: () => false,
  isCloudConnection: () => false,
  useConnection: () => ({
    status: 'disconnected',
    url: 'http://localhost',
    error: null,
    mode: 'local',
    auth: 'none',
    oidcLoginUrl: '',
    capabilities: {},
    user: null,
  }),
}))
const browserSessionsModule = await import('@/lib/browserSessions')
mock.module('@/lib/browserSessions', () => ({
  ...browserSessionsModule,
  useSessionPreview: () => ({ target: { displayUrl: '', sourceUrl: '' }, setTarget: () => {} }),
}))
mock.module('@/lib/appearance', () => ({
  useComposerRingColors: () => [],
  useEffectsEnabled: () => false,
  useShowModelIcons: () => false,
  useInlineDiffs: () => true,
  useInlineShellCommands: () => true,
}))

const { Route } = await import('@/routes/sessions.$sessionId')
const { SidePanelStateProvider } = await import('@/components/session/SidePanelState')
const { ToastProvider } = await import('@/components/ui/toast')
const { TitlebarProvider } = await import('@/lib/titlebar')
const { VoiceProvider } = await import('@/lib/voice/VoiceProvider')
const { BrowserSessions, BrowserSessionsContext } = await import('@/lib/browserSessions')
const { keys } = await import('@/lib/query/keys')
const { ApiError } = await import('@/lib/api/response')

const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, retryDelay: 10, staleTime: Infinity } } })
const sessions = new BrowserSessions()
const rootRoute = createRootRoute({
  component: () => createElement(ToastProvider, null,
    createElement(TitlebarProvider, null,
      createElement(VoiceProvider, null,
        createElement(BrowserSessionsContext.Provider, { value: sessions },
          createElement(SidePanelStateProvider, null, createElement(Outlet)))))),
})
const router = createRouter({
  routeTree: rootRoute.addChildren([Route.update({ path: '/sessions/$sessionId', getParentRoute: () => rootRoute })]),
  history: createMemoryHistory({ initialEntries: ['/sessions/thread'] }),
  isServer: true,
})
await router.load()
const render = () => renderToString(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })))
const page = {
  session: { id: 'thread', slug: 'thread', runtime: 'acp', status: 'running', created_at: '2026-09-14T18:00:00Z', updated_at: '2026-09-14T18:00:00Z' },
  messages: [{ seq: 1, role: 'user', content: 'Keep this conversation visible', blocks: [], created_at: '2026-09-14T18:00:00Z' }],
  events: [],
  history_revision: 1,
  replay_cursor: 1,
  oldest_seq: 1,
  server_head_seq: 1,
  has_earlier: false,
}
const queryKey = keys.sessionMessages('thread')
client.setQueryData(queryKey, page)
const before = render()
const conflict = new ApiError(409, 'session history changed; reload from the latest page')
await client.fetchQuery({ queryKey, staleTime: 0, queryFn: () => Promise.reject(new ApiError(503, 'Service unavailable')) }).catch(() => {})
const after = render()
const query = client.getQueryCache().find({ queryKey })
const requests = []
let conflicts = 3
const freshPage = {
  ...page,
  history_revision: 2,
  has_earlier: true,
  replay_cursor: 3,
  oldest_seq: 3,
  server_head_seq: 3,
  messages: [{ ...page.messages[0], seq: 3, content: 'Latest conversation' }],
}
globalThis.fetch = async (input) => {
  const url = new globalThis.URL(String(input))
  requests.push(url.search)
  if (Number.isFinite(conflicts) && !url.searchParams.has('before_seq')) {
    return globalThis.Response.json(freshPage)
  }
  if (conflicts-- > 0) {
    return globalThis.Response.json({ error: conflict.message }, { status: 409 })
  }
  return globalThis.Response.json({
    ...freshPage,
    has_earlier: false,
    oldest_seq: 2,
    replay_cursor: 2,
    messages: [{ ...page.messages[0], seq: 2, content: 'Earlier current history' }],
  })
}
function nextFailure() {
  return new Promise((resolve) => {
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.query === query && ['failed', 'error'].includes(event.action.type)) {
        unsubscribe()
        resolve()
      }
    })
  })
}

const observer = new QueryObserver(client, { ...query.options, refetchOnMount: false })
const unsubscribe = observer.subscribe(() => {})
const firstFailure = nextFailure()
const refresh = client.fetchQuery({ ...query.options, staleTime: 0 }).catch(() => {})
await firstFailure
client.setQueryData(queryKey, (previous) => ({ ...previous, session: { ...previous.session, title: 'Live metadata update' } }))
const during = render()
await refresh
const recovered = render()
const recoveryRequests = [...requests]

conflicts = Infinity
const cancellingFailure = nextFailure()
const cancelled = client.fetchQuery({ ...query.options, staleTime: 0 }).catch(() => {})
await cancellingFailure
unsubscribe()
await cancelled
const requestsAtUnmount = requests.length
await new Promise((resolve) => globalThis.setTimeout(resolve, 30))
const requestsAfterUnmount = requests.length - requestsAtUnmount

client.removeQueries({ queryKey })
let failureRequests = 0
globalThis.fetch = async () => {
  failureRequests++
  return globalThis.Response.json({ error: 'Internal database details' }, { status: 503 })
}
await client.fetchQuery({ ...query.options, staleTime: 0 }).catch(() => {})
const failed = render()

const recovery = {
  before,
  after,
  failed,
  during,
  recovered,
  requests: recoveryRequests,
  requestsAfterUnmount,
  failureRequests,
}
client.clear()

const { setApiServerMode } = await import('@/lib/api/client')
const { botChat } = await import('@/lib/bots')
const { deriveSessionView } = await import('@/components/session/sessionView')
const { useSessionHistory } = await import('@/lib/hooks/useSessionHistory')
setApiServerMode('local', { pagination: true })
const bot = { id: 'bot', name: 'Bot' }
const botKey = keys.sessionMessages(bot.id)
const liveKey = keys.sessionEvents(bot.id)
const reply = {
  seq: 11, session_id: bot.id, type: 'room_message', at: '2026-09-14T18:00:01Z',
  room_message: { speaker: 'bot', text: 'Delivered bot reply' },
}
const saved = { ...reply, seq: 8, room_message: { ...reply.room_message, text: 'Previous reply' } }
const botPage = {
  ...page, session: { ...page.session, id: bot.id, slug: bot.id, backend: 'local', source_type: 'bot' },
  messages: [{ ...page.messages[0], from_user: true }],
  events: [saved], metadata_etag: '"bot"', oldest_seq: 1, replay_cursor: 10, latest_event_seq: 10,
}
client.setQueryData(botKey, botPage)
function BotHistory() {
  useSessionHistory(bot.id, () => {})
  return null
}
renderToString(createElement(QueryClientProvider, { client }, createElement(BotHistory)))
const botQuery = client.getQueryCache().find({ queryKey: botKey })
client.setQueryData(liveKey, [])
const liveQuery = client.getQueryCache().find({ queryKey: liveKey })
const bubbleCounts = []
const observe = () => {
  const history = client.getQueryData(botKey)
  const view = deriveSessionView(history, client.getQueryData(liveKey) ?? [])
  const count = botChat(history.messages, view.displayEvents, bot, []).entries
    .filter((entry) => entry.text === reply.room_message.text).length
  if (bubbleCounts.at(-1) !== count) bubbleCounts.push(count)
}
const stopObserving = client.getQueryCache().subscribe(({ query, type }) => {
  if (type === 'updated' && (query === botQuery || query === liveQuery)) observe()
})
const earlierRevisions = []
const acceptedRevisions = []
client.setQueryData(liveKey, [reply])
for (const [revision, replayCursor] of [[2, 10], [1, 9], [3, 11]]) {
  globalThis.fetch = async (input) => {
    const url = new globalThis.URL(String(input))
    const older = url.searchParams.has('before_seq')
    if (older) earlierRevisions.push(url.searchParams.get('history_revision'))
    return globalThis.Response.json({
      ...botPage, history_revision: revision, oldest_seq: older ? 1 : 8,
      replay_cursor: older ? 1 : replayCursor, latest_event_seq: older ? 1 : replayCursor,
      has_earlier: !older, messages: older ? botPage.messages : [],
      events: older ? [] : revision === 3 ? [saved, reply] : [saved],
    })
  }
  await client.fetchQuery({ ...botQuery.options, staleTime: 0 })
  acceptedRevisions.push(client.getQueryData(botKey).history_revision)
  if (revision === 2) client.setQueryData(liveKey, [reply])
}
stopObserving()
globalThis.fetch = async () => globalThis.Response.json({
  ...botPage, history_revision: 3, oldest_seq: 0, replay_cursor: 0,
  latest_event_seq: 0, events: [], messages: [],
})
await client.fetchQuery({ ...botQuery.options, staleTime: 0 })
globalThis.postMessage({
  ...recovery, bubbleCounts, earlierRevisions, acceptedRevisions,
  rewound: { cursor: client.getQueryData(botKey).replay_cursor, live: client.getQueryData(liveKey) },
})
client.clear()
