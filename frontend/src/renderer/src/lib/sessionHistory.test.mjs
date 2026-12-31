import { expect, test } from 'bun:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { sessionEventsQuery } from '@/lib/api/sessions'
import { botChat } from './bots'
import { coalesceSessionEvents } from './sessionEvents'
import { completeLatestHistory, loadEarlierHistoryPages, mergeEarlierHistory, mergeHistoryDelta, mergeLatestHistory, reconcileLiveHistory } from './sessionHistory'

const at = '2026-11-30T01:00:00Z'
const bot = { id: 'bot', name: 'Bot' }
const session = { id: bot.id, backend: 'local', source_type: 'bot' }
const history = (oldest, head, revision, messages, events, hasEarlier = false) => ({
  session, oldest_seq: oldest, replay_cursor: head, latest_event_seq: head, history_revision: revision,
  messages, events, has_earlier: hasEarlier,
})
const event = (seq, type) => ({ seq, type, at, session_id: bot.id })
const reply = (seq, text) => ({ ...event(seq, 'room_message'), room_message: { speaker: 'bot', text } })
const message = { seq: 1, role: 'user', from_user: true, created_at: at, content: 'saved question' }
const bubbles = (page, live = []) => botChat(page.messages, coalesceSessionEvents([...page.events, ...live]), bot, []).entries.map((entry) => entry.text)

test('Cloud delta preserves earlier rows and replaces a resumed thought before applying the live suffix', () => {
  const thought = (seq, text) => ({
    ...event(seq, 'acp_thought'), projection_key: 'thought', projection_op: 'append', acp: { id: bot.id, thought: text },
  })
  const current = { ...history(1, 2, 1, [message], [thought(2, 'Review ')], true), session: { ...session, backend: 'cloud' } }
  const reaction = { emoji: '👍', count: 1, reacted_by_me: false }
  const delta = { ...current, replay_cursor: 4, oldest_seq: 3, has_earlier: false, messages: [],
    events: [{ ...thought(3, 'Review finished'), projection_op: 'replace' }, { ...event(4, 'message_reactions_updated'), message_id: '1', reactions: [reaction] }],
  }
  const merged = mergeHistoryDelta(current, delta)
  const live = reconcileLiveHistory([thought(3, 'finished'), thought(5, ' and saved')], merged)
  const display = coalesceSessionEvents([...merged.events, ...live])
  expect(display.map((item) => item.acp.thought)).toEqual(['Review finished and saved'])
  expect(merged.messages).toEqual([{ ...message, reactions: [reaction] }])
  expect(merged.oldest_seq).toBe(1)
  expect(merged.has_earlier).toBe(true)
})

test('a private tool tail and new replay cursor cannot remove loaded bot chat', async () => {
  const saved = reply(2, 'saved reply')
  const streamed = reply(3, 'reply received live')
  const current = history(1, 2, 8, [message], [saved])
  const tools = Array.from({ length: 200 }, (_, i) => event(i + 4, 'acp_tool'))
  const tail = history(4, 203, 9, [], tools, true)
  expect(bubbles(tail)).toEqual([])
  for (const incoming of [tail, { ...tail, history_revision: 8 }, { ...tail, oldest_seq: 2 }]) {
    const complete = await completeLatestHistory(current, incoming, async () => history(1, incoming.oldest_seq - 1, incoming.history_revision, [message], [saved]))
    const refreshed = mergeLatestHistory(current, complete)
    const live = reconcileLiveHistory([saved, streamed, tools[0]], refreshed)
    expect(live).toEqual([streamed])
    expect(bubbles(refreshed, live)).toEqual(['saved question', 'saved reply', 'reply received live'])
    const hydrated = mergeLatestHistory(refreshed, history(1, 203, 9, [message], [saved, streamed]))
    expect(reconcileLiveHistory(live, hydrated)).toEqual([])
    expect(bubbles(hydrated)).toEqual(bubbles(refreshed, live))
  }
})

test('a gap refresh walks disjoint canonical pages to the previous cursor', async () => {
  const latest = history(10, 12, 2, [], [reply(10, 'latest')], true)
  const before = new Map([
    [10, history(7, 9, 2, [], [reply(8, 'during the gap')], true)],
    [7, history(3, 6, 2, [message], [reply(5, 'previous reply')], true)],
  ])
  const pages = await loadEarlierHistoryPages(latest, async (cursor) => before.get(cursor.oldest_seq), 5)
  const hydrated = mergeEarlierHistory(latest, ...pages)
  expect(hydrated.oldest_seq).toBe(3)
  expect(hydrated.replay_cursor).toBe(12)
  expect(bubbles(hydrated)).toEqual(['saved question', 'previous reply', 'during the gap', 'latest'])
})

test('a saved replacement retires a streamed snapshot while a gap keeps its live events', () => {
  const previous = { ...event(2, 'voice_message'), voice: { text: 'partial' }, projection_key: 'utterance', projection_op: 'replace' }
  const saved = { ...previous, seq: 4, voice: { text: 'final' } }
  const goalClear = event(3, 'goal_clear')
  expect(reconcileLiveHistory([previous, goalClear], history(4, 5, 2, [], [saved]))).toEqual([goalClear])
})

test('out-of-order stale history responses cannot regress newer messages or cursors', () => {
  const regular = { id: 'thread-1', backend: 'local' }
  const newer = {
    session: regular, oldest_seq: 10, replay_cursor: 25, latest_event_seq: 25, history_revision: 4,
    messages: [{ seq: 2, role: 'user', created_at: at, content: 'latest prompt' }],
    events: [event(25, 'acp_message')],
    has_earlier: true,
  }
  const olderCursor = {
    ...newer, oldest_seq: 1, replay_cursor: 15, latest_event_seq: 15,
    messages: [{ seq: 1, role: 'user', created_at: at, content: 'old prompt' }],
    events: [event(15, 'acp_message')],
  }
  const olderRevision = { ...olderCursor, history_revision: 3, replay_cursor: 99, latest_event_seq: 99 }

  expect(mergeLatestHistory(newer, olderCursor)).toBe(newer)
  expect(mergeLatestHistory(newer, olderRevision)).toBe(newer)
})

test('canonical mergeLatestHistory preserves has_earlier=false when earlier pages reach start', () => {
  const regular = { id: 'thread-1', backend: 'local' }
  const initial = {
    session: regular, oldest_seq: 10, replay_cursor: 20, latest_event_seq: 20, history_revision: 2,
    messages: [{ seq: 2, role: 'user', created_at: at, content: 'second' }],
    events: [],
    has_earlier: true,
  }
  const withEarlier = mergeEarlierHistory(initial, {
    session: regular, oldest_seq: 1, replay_cursor: 9, latest_event_seq: 9, history_revision: 2,
    messages: [{ seq: 1, role: 'user', created_at: at, content: 'first' }],
    events: [],
    has_earlier: false,
  })
  const merged = mergeLatestHistory(initial, withEarlier)
  expect(merged.has_earlier).toBe(false)
  expect(merged.oldest_seq).toBe(1)
  expect(merged.messages.map((m) => m.seq)).toEqual([1, 2])
})

test('live thread events survive an immediate return and expire with inactive history', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })
  const options = sessionEventsQuery(bot.id)
  const open = () => new QueryObserver(client, options).subscribe(() => {})
  const leave = open()
  const live = [reply(3, 'new reply')]
  client.setQueryData(options.queryKey, live)
  leave()
  const leaveAgain = open()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(client.getQueryData(options.queryKey)).toEqual(live)
  leaveAgain()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(client.getQueryData(options.queryKey)).toBeUndefined()
})
