import { describe, expect, test } from 'bun:test'
import { coalesceSessionEvents } from '@/lib/sessionEvents'
import { loadEarlierHistoryPages, mergeEarlierHistory, mergeLatestHistory } from '@/lib/sessionHistory'

const session = { id: 'thread' }
const message = (seq, content) => ({ seq, role: seq % 2 ? 'user' : 'assistant', content, blocks: [], created_at: new Date(seq * 1000).toISOString() })
const text = (seq, content) => ({
  seq,
  projection_key: 'acp_text:thread:agent:acp_message:message:one',
  projection_op: 'append',
  session_id: 'thread',
  type: 'acp_message',
  content,
  acp: { id: 'agent', text_run_id: 'message:one' },
  at: new Date(seq * 1000).toISOString(),
})

describe('session history ownership', () => {
  test('keeps earlier pages when the latest page refetches', () => {
    const current = {
      session,
      history_revision: 4,
      oldest_seq: 1, replay_cursor: 2,
      messages: [message(1, 'old'), message(2, 'middle')],
      events: [text(1, 'Hel')],
      has_earlier: false,
    }
    const latest = {
      session,
      history_revision: 4,
      messages: [message(2, 'middle'), message(3, 'latest')],
      events: [text(2, 'lo')],
      has_earlier: true,
      oldest_seq: 2, replay_cursor: 3,
    }

    const merged = mergeLatestHistory(current, latest)

    expect(merged.messages.map((item) => item.seq)).toEqual([1, 2, 3])
    expect(coalesceSessionEvents(merged.events).map((event) => event.content)).toEqual(['Hello'])
    expect(merged.has_earlier).toBe(false)
  })

  test('drops stale accumulated pages when compaction changes the revision', () => {
    const current = { session, history_revision: 4, messages: [message(1, 'stale')] }
    const latest = { session, history_revision: 5, messages: [message(9, 'fresh')] }

    expect(mergeLatestHistory(current, latest)).toBe(latest)
  })

  test('composes a text run split across physical pages', () => {
    const current = { session, history_revision: 7, messages: [], events: [text(2, 'lo')] }
    const earlier = { session, history_revision: 7, messages: [], events: [text(1, 'Hel')] }

    const merged = mergeEarlierHistory(current, earlier)

    expect(coalesceSessionEvents(merged.events).map((event) => event.content)).toEqual(['Hello'])
  })

  test('rejects a continuation page whose cursors do not advance', async () => {
    const current = {
      session,
      history_revision: 7,
      messages: [message(15, 'latest prompt')],
      events: [],
      has_earlier: true,
      oldest_seq: 15,
    }

    await expect(loadEarlierHistoryPages(current, async () => current)).rejects.toThrow(
      'Earlier history cursor did not advance',
    )
  })
})

test('loads one bot page and keeps a newer arrival while prepending it', async () => {
  const current = {
    session: { id: 'bot', source_type: 'bot' }, history_revision: 7,
    messages: [], events: [text(100, 'latest')], has_earlier: true, oldest_seq: 100,
  }
  const earlier = { ...current, events: [text(80, 'earlier')], oldest_seq: 80 }
  let calls = 0
  const pages = await loadEarlierHistoryPages(current, async () => {
    calls += 1
    if (calls > 1) {
      throw new Error('Fetched past one bot page')
    }
    return earlier
  })
  const arrived = { ...current, events: [text(101, 'latestnew')], latest_event_seq: 101 }
  const merged = mergeEarlierHistory(arrived, ...pages)
  expect(calls).toBe(1)
  expect(coalesceSessionEvents(merged.events).at(-1).content).toBe('earlierlatestnew')
  expect(merged.latest_event_seq).toBe(101)
  expect(merged.oldest_seq).toBe(80)
})
