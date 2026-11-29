import type { QueryClient } from '@tanstack/react-query'
import type { ChatMessage, SessionEvent, SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { eventAnchor } from '@/lib/reply'

// One emoji on a message: how many people gave it and whether the reader did.
export interface Reaction {
  emoji: string
  count: number
  reacted_by_me: boolean
}

// What a message's reactions now are, as the server answers a change and
// announces it to everyone watching the thread.
export interface MessageReactions {
  message_id: string
  reactions: Reaction[]
}

export const QUICK_REACTIONS = ['❤️', '👍', '👎', '‼️', '😂', '✅']

export const MORE_REACTIONS = [
  '😀', '😄', '😁', '😊', '🙂', '😉', '😍', '🥰',
  '😘', '😎', '🤩', '🥳', '🤗', '🤔', '🫡', '🤝',
  '😅', '🤣', '😇', '😌', '😴', '🙃', '😐', '🙄',
  '😬', '😮', '😳', '🥺', '😢', '😭', '😤', '😡',
  '🤯', '😱', '🤐', '🤫', '🫠', '🤷', '🤦', '💀',
  '👏', '🙌', '🙏', '💪', '👌', '🤞', '✌️', '👀',
  '👋', '🫶', '💯', '🔥', '✨', '🎉', '🚀', '⭐',
  '💡', '🎯', '🏆', '💰', '📌', '🧠', '⏳', '🐛',
  '❓', '❗', '⚠️', '🚫', '❌', '➕', '➖', '💔',
  '🧡', '💛', '💚', '💙', '💜', '🖤', '☕', '🍀',
]

// The ID the server keeps a message's reactions under: a stored message's seq,
// or the key an event's message is rendered under.
export function reactionMessageId(anchor: string): string {
  return anchor.startsWith('m') ? anchor.slice(1) : anchor
}

// What giving or taking back `emoji` leaves, before the server answers.
export function toggledReactions(reactions: Reaction[], emoji: string): Reaction[] {
  const given = reactions.find((reaction) => reaction.emoji === emoji)
  if (!given) return [...reactions, { emoji, count: 1, reacted_by_me: true }]
  if (!given.reacted_by_me) return reactions.map((reaction) => (reaction === given ? { ...given, count: given.count + 1, reacted_by_me: true } : reaction))
  if (given.count > 1) return reactions.map((reaction) => (reaction === given ? { ...given, count: given.count - 1, reacted_by_me: false } : reaction))
  return reactions.filter((reaction) => reaction !== given)
}

function withReactions<T extends ChatMessage | SessionEvent>(record: T, reactions: Reaction[]): T {
  return { ...record, reactions: reactions.length ? reactions : undefined }
}

function eventsWithReactions(events: SessionEvent[], update: MessageReactions): SessionEvent[] {
  const index = events.findIndex((event) => eventAnchor(event) === update.message_id)
  return index < 0 ? events : events.with(index, withReactions(events[index], update.reactions))
}

function historyWithReactions(history: SessionMessages, update: MessageReactions): SessionMessages {
  const index = history.messages.findIndex((message) => String(message.seq) === update.message_id)
  if (index < 0) return { ...history, events: eventsWithReactions(history.events, update) }
  return { ...history, messages: history.messages.with(index, withReactions(history.messages[index], update.reactions)) }
}

// A message's reactions live on its record, which the thread may hold both in
// its loaded history and among the events that arrived since.
export function applyMessageReactions(queryClient: QueryClient, sessionId: string, update: MessageReactions): void {
  queryClient.setQueryData<SessionMessages>(keys.sessionMessages(sessionId), (history) => history && historyWithReactions(history, update))
  queryClient.setQueryData<SessionEvent[]>(keys.sessionEvents(sessionId), (events) => events && eventsWithReactions(events, update))
}
