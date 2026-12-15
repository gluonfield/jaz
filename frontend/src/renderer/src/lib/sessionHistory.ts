import type { ChatMessage, SessionEvent, SessionMessages } from '@/lib/api/types'
import { opensBotTurn } from '@/lib/bots'
import { historyWithReactions } from '@/lib/reactions'

export function mergeLatestHistory(current: SessionMessages | undefined, latest: SessionMessages): SessionMessages {
  if (!current) return latest
  if (current.history_revision > 0 && latest.history_revision > 0 && latest.history_revision < current.history_revision) {
    return current
  }
  if (current.history_revision !== latest.history_revision) return latest
  if (latest.replay_cursor < current.replay_cursor) return current
  if (!historyOverlaps(current, latest)) return latest
  const oldest = olderCursor(current.oldest_seq, latest.oldest_seq)
  const boundary = oldest === current.oldest_seq && (oldest !== latest.oldest_seq || !current.has_earlier) ? current : latest
  return {
    ...latest,
    messages: mergeMessages(current.messages, latest.messages),
    events: historyEvents([...current.events, ...latest.events]),
    acp_meta: { ...current.acp_meta, ...latest.acp_meta },
    has_earlier: boundary.has_earlier,
    oldest_seq: oldest,
  }
}

export function mergeHistoryDelta(current: SessionMessages, delta: SessionMessages): SessionMessages {
  const updates = delta.events.filter((event) => event.type === 'message_reactions_updated')
  return updates.reduce<SessionMessages>((history, event) => event.message_id
    ? historyWithReactions(history, { message_id: event.message_id, reactions: event.reactions ?? [] })
    : history, {
    ...delta,
    messages: mergeMessages(current.messages, delta.messages),
    acp_meta: { ...current.acp_meta, ...delta.acp_meta },
    events: historyEvents([...current.events, ...delta.events.filter((event) => event.type !== 'message_reactions_updated')]),
    oldest_seq: current.oldest_seq || delta.oldest_seq,
    has_earlier: current.has_earlier,
  })
}

export function mergeEarlierHistory(current: SessionMessages, ...pages: SessionMessages[]): SessionMessages {
  if (!pages.length) return current
  const boundary = pages.at(-1)!
  const chronological = pages.reverse()
  return {
    ...current,
    messages: mergeMessages(...chronological.map((page) => page.messages), current.messages),
    events: historyEvents([
      ...chronological.flatMap((page) => page.events),
      ...current.events,
    ]),
    acp_meta: Object.assign({}, ...chronological.map((page) => page.acp_meta), current.acp_meta),
    has_earlier: boundary.has_earlier,
    oldest_seq: olderCursor(current.oldest_seq, boundary.oldest_seq),
  }
}

export async function loadEarlierHistoryPages(
  current: SessionMessages,
  loadPage: (cursor: SessionMessages) => Promise<SessionMessages>,
  throughSeq?: number,
): Promise<SessionMessages[]> {
  const pages: SessionMessages[] = []
  let cursor = current
  while (cursor.has_earlier) {
    if (!cursor.oldest_seq) {
      throw new Error('Earlier history has no continuation cursor')
    }
    const page = await loadPage(cursor)
    if (page.history_revision !== cursor.history_revision) {
      throw new Error('Earlier history revision changed')
    }
    if (page.has_earlier && (!page.oldest_seq || page.oldest_seq >= cursor.oldest_seq)) {
      throw new Error('Earlier history cursor did not advance')
    }
    pages.push(page)
    cursor = page
    if (throughSeq === undefined || page.oldest_seq <= throughSeq) break
  }
  return pages
}

export async function completeLatestHistory(
  current: SessionMessages | undefined,
  latest: SessionMessages,
  loadPage: (cursor: SessionMessages) => Promise<SessionMessages>,
): Promise<SessionMessages> {
  if (!current || !latest.has_earlier || latest.history_revision < current.history_revision) return latest
  const throughSeq = latest.history_revision > current.history_revision ? current.oldest_seq : current.replay_cursor
  if (!throughSeq || latest.oldest_seq <= throughSeq) return latest
  return mergeEarlierHistory(latest, ...await loadEarlierHistoryPages(latest, loadPage, throughSeq))
}

function historyEvents(events: SessionEvent[]): SessionEvent[] {
  const bySequence = new Map<number, SessionEvent>()
  for (const event of events) {
    if (event.seq === undefined) continue
    const previous = bySequence.get(event.seq)
    if (event.projection_op === 'append' && previous?.projection_op === 'replace') continue
    bySequence.set(event.seq, event)
  }
  return [...bySequence.entries()].sort(([a], [b]) => a - b).map(([, event]) => event)
}

function mergeMessages(...groups: ChatMessage[][]): ChatMessage[] {
  const messages = new Map<number, ChatMessage>()
  for (const group of groups) {
    for (const message of group) messages.set(message.seq, message)
  }
  return [...messages.values()].sort((a, b) => a.seq - b.seq)
}

export function historyOverlaps(current: SessionMessages, latest: SessionMessages): boolean {
  return latest.oldest_seq <= current.replay_cursor && current.oldest_seq <= latest.replay_cursor
}

function olderCursor(current: number, latest: number): number {
  if (!current) return latest
  if (!latest) return current
  return Math.min(current, latest)
}

export function reconcileLiveHistory(live: SessionEvent[], history?: SessionMessages): SessionEvent[] {
  const cursor = history?.replay_cursor
  if (!history || !cursor || !live.some((event) => event.seq && event.seq <= cursor)) return live
  const bot = history.session.source_type === 'bot'
  const oldest = history.has_earlier ? history.oldest_seq : undefined
  const covered = new Set<number>()
  const replacements = new Map<string, number>()
  if (bot || oldest !== undefined) {
    for (const event of history.events) {
      if (!event.seq) continue
      covered.add(event.seq)
      if (event.projection_key && event.projection_op === 'replace') replacements.set(event.projection_key, event.seq)
    }
  }
  const next = live.filter((event) => {
    if (!event.seq || event.seq > cursor) return true
    if (covered.has(event.seq)) return false
    if (event.projection_key && (replacements.get(event.projection_key) ?? 0) >= event.seq) return false
    if (!bot) return oldest !== undefined && event.seq < oldest
    return Boolean(opensBotTurn(event) || event.room_message || event.voice || event.artifact || event.mcp_app ||
      event.permission || event.loop_created || event.side_chat || event.goal ||
      ['agent_switch', 'acp', 'goal_clear'].includes(event.type))
  })
  return next.length === live.length ? live : next
}
