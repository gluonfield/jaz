import { mock } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'

mock.module('@/lib/theme', () => ({ useTheme: () => ({ resolved: 'light' }) }))
mock.module('@/lib/appearance', () => ({
  useEffectsEnabled: () => false,
  useInlineDiffs: () => false,
  useInlineShellCommands: () => false,
}))
const requests = []
mock.module('@/lib/clientRuntime', () => ({
  DEFAULT_API_BASE_URL: 'http://127.0.0.1:5299',
  clientRuntime: { platform: 'browser', defaultApiBaseUrl: () => 'http://127.0.0.1:5299' },
  backendFetch: async (url, init) => {
    requests.push({ url, method: init.method, auth: init.headers.get('Authorization') })
    return globalThis.Response.json({ token: 'file-grant' })
  },
  backendTransportUrl: (url) => url,
  openExternal: () => {},
}))
globalThis.localStorage = { getItem: () => null }

const { ChatLog } = await import('./ChatLog')
const history = { scrollRef: { current: null }, paging: { hasEarlier: false, loading: false, loadEarlier: async () => false } }
const { botChat } = await import('@/lib/bots')
const client = new QueryClient()
const self = { id: 'bot-1', name: 'Bot' }
const attachments = [
  { type: 'attachment', id: 'text-1', name: 'pasted-text-1.txt', mime_type: 'text/plain' },
  { type: 'attachment', id: 'image-1', name: 'screenshot.png', mime_type: 'image/png' },
]
const html = ['', 'Read these'].map((text) => {
  const messages = [{
    seq: 1,
    role: 'user',
    from_user: true,
    content: text,
    created_at: '2026-10-06T09:00:00Z',
    blocks: [{ type: 'text', text }, ...attachments],
  }]
  const { entries } = botChat(messages, [], self, [])
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(ChatLog, { entries, bots: [], named: false, working: [], ...history }),
  ))
})
// A message's lines, and how many say it is still sending, as its delivery changes.
const delivery = Object.fromEntries(['', 'Read these'].map((text) => [text, [undefined, 'sending', 'failed'].map((state) => {
  const { entries } = botChat([{
    seq: 1,
    role: 'user',
    from_user: true,
    content: text,
    created_at: '2026-10-06T09:00:00Z',
    blocks: text ? [{ type: 'text', text }] : attachments,
    delivery: state && { id: 'a', state },
  }], [], self, [])
  const count = { lines: 0, sending: 0 }
  new globalThis.HTMLRewriter()
    .on('div[aria-busy] > div > *', { element: () => void count.lines++ })
    .on('[role="status"]', { element: () => void count.sending++ })
    .transform(renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(ChatLog, { entries, bots: [], named: false, working: [], ...history }),
    )))
  return count
})]))
const bots = [
  { id: 'b', name: 'Business Opportunist', avatar: { shape: 'circle', color: 'purple' } },
  { id: 'c', name: 'Planner', avatar: { shape: 'blob', color: 'blue' } },
  { id: 'd', name: 'Shared name' },
  { id: 'e', name: 'Shared name' },
  { id: 'outside', name: 'Business Opportunist' },
  { id: 'f', name: 'R&D', avatar: { shape: 'circle', color: 'green' } },
  { id: 'g', name: 'Research_Lab', avatar: { shape: 'circle', color: 'blue' } },
  { id: 'h', name: 'R&amp;D', avatar: { shape: 'circle', color: 'orange' } },
]
const { botsQuery } = await import('@/lib/api/bots')
client.setQueryData(botsQuery.queryKey, bots)
const messages = [
  '[@Business Opportunist] Please check this.',
  '[@Business Opportunist](bot:c) Explicit ID wins.',
  '[@Shared name] [@Missing] remain text.',
  '`[@Business Opportunist]` and `[@Business Opportunist](bot:b)`',
  '```text\n[@Business Opportunist](bot:b)\n```',
  '[@Business Opportunist](https://example.com)',
  '[@R&amp;D] and [@Research\\_Lab]',
  '[@R&amp;D](bot:f) and [@Research\\_Lab](bot:g) and [@R\\&amp;D]',
]
const events = messages.map((text, index) => ({
  seq: index + 1,
  type: 'room_message',
  at: '2026-10-06T09:00:00Z',
  room_message: { speaker: 'bot', bot_id: 'a', name: 'Researcher', text },
}))
const entries = botChat([], events, self, []).entries
const rootRoute = createRootRoute({
  component: () => createElement(ChatLog, {
    entries, bots, mentionBots: bots.filter((bot) => bot.id !== 'outside'), named: false, working: [], ...history,
  }),
})
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ['/'] }),
  isServer: true,
})
await router.load()
const mentions = renderToStaticMarkup(createElement(QueryClientProvider, { client },
  createElement(RouterProvider, { router }),
))
// A bot's message and the person's reply to it, as the thread lets replies
// start, lets them only be followed, or knows nothing of them.
const { ReplyActions } = await import('@/components/session/Reply')
const savedReply = {
  seq: 4,
  role: 'user',
  from_user: true,
  content: 'Shorter please',
  created_at: '2026-10-06T09:02:00Z',
  blocks: [{ type: 'reply', id: 'ebot-1:7', role: 'assistant', text: 'Excerpt from the earlier message' }, { type: 'text', text: 'Shorter please' }],
}
const roomMessage = {
  seq: 7,
  session_id: 'bot-1',
  type: 'room_message',
  at: '2026-10-06T09:01:00Z',
  room_message: { speaker: 'bot', bot_id: 'bot-1', name: 'Bot', text: 'Here is the draft' },
}
const { ArtifactPanelContext } = await import('@/lib/artifactPanel')
const saved = {
  session_id: self.id, type: 'acp_tool', seq: 6, at: '2026-10-06T09:00:50Z',
  acp: { id: self.id, agent: 'antigravity', tool_calls: [{
    id: 'save', title: 'MCP Tool create_artifact', kind: 'execute', status: 'completed',
    raw_output: JSON.stringify({ app_id: 'clock', title: 'World clock', kind: 'artifact', visibility: 'private' }),
  }] },
}
const cards = botChat([], [saved, roomMessage], self, []).entries
const deliveryHTML = renderToStaticMarkup(createElement(QueryClientProvider, { client },
  createElement(ArtifactPanelContext, { value: { openPublishedApp: () => {} } },
    createElement(ChatLog, { entries: cards, bots: [], named: false, working: [], ...history }),
  ),
))
const answered = botChat([savedReply], [roomMessage], self, []).entries
const replies = [{ start: () => {}, jump: () => {} }, { jump: () => {} }, null].map((actions) => {
  const seen = { anchors: [], menuButtons: 0, quote: '', quoteLeads: false }
  new globalThis.HTMLRewriter()
    .on('[data-reply-anchor]', { element: (element) => void seen.anchors.push(element.getAttribute('data-reply-anchor')) })
    .on('button[aria-label="Message actions"]', { element: () => void seen.menuButtons++ })
    // The quote is the one button named by its text.
    .on('button:not([aria-label])', {
      element: (element) => void (seen.quoteLeads = !element.hasAttribute('disabled')),
      text: (chunk) => void (seen.quote += chunk.text),
    })
    .transform(renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(ReplyActions, { value: actions },
        createElement(ChatLog, { entries: answered, bots: [], named: false, working: [], ...history }),
      ),
    )))
  return seen
})
// The same two messages with reactions, where the thread takes them and where it does not.
const { ReactionActions } = await import('@/components/session/Reactions')
const userReactions = [{ emoji: '👍', count: 1, reacted_by_me: true }]
const assistantReactions = [{ emoji: '❤️', count: 1, reacted_by_me: true }, { emoji: '🚀', count: 3, reacted_by_me: false }]
const reacted = botChat(
  [{ ...savedReply, reactions: userReactions }],
  [{ ...roomMessage, reactions: assistantReactions }],
  self,
  [],
).entries
const reactions = [() => {}, null].map((react) => {
  const pills = []
  new globalThis.HTMLRewriter()
    .on('button[aria-pressed]', { element: (element) => void pills.push(`${element.getAttribute('aria-label')} ${element.getAttribute('aria-pressed')} ${element.hasAttribute('disabled') ? 'shown' : 'toggles'}`) })
    .transform(renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(ReactionActions, { value: react },
        createElement(ChatLog, { entries: reacted, bots: [], named: false, working: [], ...history }),
      ),
    )))
  return pills
})

const { Transcript } = await import('@/components/session/Transcript')
const regular = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Transcript, {
  ...history,
  messages: [
    { ...savedReply, reactions: userReactions },
    { seq: 6, role: 'assistant', content: 'Saved assistant message', blocks: [], created_at: '2026-10-06T09:03:00Z', reactions: assistantReactions },
  ],
  events: [{ seq: 7, session_id: 'regular-1', type: 'acp', at: '2026-10-06T09:04:00Z', content: 'Live assistant message', reactions: assistantReactions }],
})))
const regularActions = []
new globalThis.HTMLRewriter()
  .on('button', { element: (element) => void regularActions.push([element.getAttribute('aria-label'), element.getAttribute('aria-haspopup'), element.getAttribute('aria-pressed')]) })
  .transform(regular)

const { apiBaseUrl, setApiAuthToken } = await import('@/lib/api/client')
const { sessionFileGrantQuery } = await import('@/lib/api/sessions')
const { FileReaderLinkProvider } = await import('@/lib/fileLinks')
setApiAuthToken(apiBaseUrl(), 'local-key', { token: 'ambient', expires_at: '2030-01-01T00:00:00Z' })
const path = '/workspace/.worktrees/design/light.png'
const preview = { ...roomMessage, room_message: { ...roomMessage.room_message, text: `![Preview](${path})` } }
const chat = botChat([], [preview], self, [])
const renderPreview = () => renderToStaticMarkup(createElement(QueryClientProvider, { client },
  createElement(FileReaderLinkProvider, { sessionId: self.id, onOpen: () => {} },
    createElement(ChatLog, { entries: chat.entries, bots: [], named: false, working: [], ...history }),
  ),
))
const pending = renderPreview()
await client.fetchQuery(sessionFileGrantQuery(self.id, path))
const granted = renderPreview()
client.clear()
globalThis.postMessage({ attachments: html, mentions, delivery, deliveryHTML, replies, reactions, regular, regularActions, pending, granted, requests })
