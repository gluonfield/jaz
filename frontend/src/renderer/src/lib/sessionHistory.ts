import type { ChatMessage, SessionEvent, SessionMessages } from '@/lib/api/types'
import { opensBotTurn } from '@/lib/bots'
import { historyWithReactions } from '@/lib/reactions'
import { coalesceSessionEvents } from '@/lib/sessionEvents'

export function isLocalBotHistory(history?: SessionMessages): boolean {
  return history?.session.backend === 'local' && history.session.source_type === 'bot' && history.replay_cursor !== undefined
}

function isPagedHistory(history: SessionMessages): boolean {
  return history.oldest_seq !== undefined && (history.metadata_etag !== undefined || history.session.backend === 'cloud')
}

export function mergeLatestHistory(current: SessionMessages | undefined, latest: SessionMessages): SessionMessages {
  if (!current) return latest
  if (current.history_revision > 0 && latest.history_revision > 0 && latest.history_revision < current.history_revision) {
    return current
  }
  const sameRevision = current.history_revision === latest.history_revision
  const currentCursor = historyReplayCursor(current)
  const latestCursor = historyReplayCursor(latest)
  if (sameRevision && currentCursor !== undefined && latestCursor !== undefined && latestCursor < currentCursor) {
    return current
  }
  const continuous = sameRevision && historyOverlaps(current, latest)
  const bot = isLocalBotHistory(latest)
  if (!continuous && (!bot || latest.metadata_etag)) return latest

  const merged = {
    ...latest,
    messages: mergeMessages(current.messages, latest.messages),
    events: historyEvents(latest, bot && !latest.metadata_etag ? [...latest.events, ...current.events] : [...current.events, ...latest.events]),
    acp_meta: { ...current.acp_meta, ...latest.acp_meta },
  }
  if (current.oldest_seq !== undefined || latest.oldest_seq !== undefined) {
    const older = olderCursor(current.oldest_seq, latest.oldest_seq)
    const useCurrent = continuous && older === current.oldest_seq && (older !== latest.oldest_seq || !current.has_earlier)
    const boundary = useCurrent ? current : latest
    return { ...merged, has_earlier: boundary.has_earlier, oldest_seq: boundary.oldest_seq }
  }
  const reachedStart =
    !current.has_earlier ||
    (!latest.has_earlier &&
      (!current.before_message_seq || (latest.messages[0]?.seq ?? Infinity) <= current.before_message_seq) &&
      (!current.before_event_seq || (latest.events[0]?.seq ?? Infinity) <= current.before_event_seq))
  return {
    ...merged,
    has_earlier: reachedStart ? false : current.has_earlier,
    before_message_seq: reachedStart ? undefined : olderCursor(current.before_message_seq, latest.before_message_seq),
    before_event_seq: reachedStart ? undefined : olderCursor(current.before_event_seq, latest.before_event_seq),
  }
}

export function mergeHistoryDelta(current: SessionMessages, delta: SessionMessages): SessionMessages {
  const updates = delta.events.filter((event) => event.type === 'message_reactions_updated')
  return updates.reduce<SessionMessages>((history, event) => event.message_id
    ? historyWithReactions(history, { message_id: event.message_id, reactions: event.reactions ?? [] })
    : history, {
    ...delta,
    messages: mergeMessages(current.messages, delta.messages),
    events: historyEvents(delta, [...current.events, ...delta.events.filter((event) => event.type !== 'message_reactions_updated')]),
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
    events: historyEvents(current, [
      ...chronological.flatMap((page) => page.events),
      ...current.events,
    ]),
    acp_meta: Object.assign({}, ...chronological.map((page) => page.acp_meta), current.acp_meta),
    has_earlier: boundary.has_earlier,
    oldest_seq: olderCursor(current.oldest_seq, chronological.find((page) => page.oldest_seq)?.oldest_seq),
    before_message_seq: boundary.before_message_seq,
    before_event_seq: boundary.before_event_seq,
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
    if (!cursor.oldest_seq && !cursor.before_message_seq && !cursor.before_event_seq) {
      throw new Error('Earlier history has no continuation cursor')
    }
    const page = await loadPage(cursor)
    if (page.history_revision !== cursor.history_revision) {
      throw new Error('Earlier history revision changed')
    }
    if (
      page.has_earlier &&
      page.oldest_seq === cursor.oldest_seq &&
      page.before_message_seq === cursor.before_message_seq &&
      page.before_event_seq === cursor.before_event_seq
    ) {
      throw new Error('Earlier history cursor did not advance')
    }
    pages.push(page)
    cursor = page
    if (throughSeq !== undefined && (page.oldest_seq ?? 0) > throughSeq) continue
    if (page.oldest_seq !== undefined || page.session.source_type === 'bot' || page.messages.some((message) => message.role === 'user') || page.events.some(opensBotTurn)) {
      break
    }
  }
  return pages
}

export async function completeLatestHistory(
  current: SessionMessages | undefined,
  latest: SessionMessages,
  loadPage: (cursor: SessionMessages) => Promise<SessionMessages>,
): Promise<SessionMessages> {
  if (!latest.has_earlier) return latest
  if (latest.oldest_seq === undefined && latest.session.source_type !== 'bot') {
    return mergeEarlierHistory(latest, ...await loadEarlierHistoryPages(latest, loadPage))
  }
  if (!current) return latest

  const paged = isPagedHistory(latest)
  const sameRevision = current.history_revision === latest.history_revision
  let throughSeq: number | undefined
  if (paged && latest.history_revision > current.history_revision) {
    throughSeq = current.oldest_seq
  } else if ((isLocalBotHistory(latest) || (paged && sameRevision)) && !historyOverlaps(current, latest)) {
    throughSeq = historyReplayCursor(current)
  }
  if (!throughSeq || (latest.oldest_seq ?? 0) <= throughSeq) return latest
  return mergeEarlierHistory(latest, ...await loadEarlierHistoryPages(latest, loadPage, throughSeq))
}

function historyEvents(history: SessionMessages, events: SessionEvent[]): SessionEvent[] {
  if (!history.metadata_etag) return coalesceSessionEvents(events)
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
  const cursor = historyReplayCursor(current)
  if (latest.oldest_seq !== undefined && cursor !== undefined) {
    return latest.oldest_seq <= cursor
  }
  if (!current.messages.length || !latest.messages.length) return true
  return current.messages.at(-1)!.seq >= latest.messages[0].seq
}

function olderCursor(current?: number, latest?: number): number | undefined {
  if (!current) return latest
  if (!latest) return current
  return Math.min(current, latest)
}

export function historyReplayCursor(history?: SessionMessages): number | undefined {
  return history?.replay_cursor ?? history?.latest_event_seq
}

export function reconcileLiveHistory(live: SessionEvent[], history?: SessionMessages): SessionEvent[] {
  const cursor = historyReplayCursor(history)
  if (!history || !cursor || !live.some((event) => event.seq && event.seq <= cursor)) return live
  const bot = isLocalBotHistory(history)
  const oldest = isPagedHistory(history) && history.has_earlier ? history.oldest_seq : undefined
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
