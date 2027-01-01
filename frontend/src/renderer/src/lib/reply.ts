import type { ChatMessage, SessionEvent } from '@/lib/api/types'
import type { ReplyTarget } from '@/lib/messageContext'

const EXCERPT_CHARS = 500

// The key a saved message's element carries for a reply to name it and find it
// again; one still on its way to the server has none.
export function messageAnchor(message: ChatMessage): string | undefined {
  return message.delivery ? undefined : `m${message.seq}`
}

// A streamed event's seq changes with every update, so its projection names it.
export function eventAnchor(event: Pick<SessionEvent, 'session_id' | 'seq' | 'source_seq' | 'projection_key'>): string | undefined {
  if (event.projection_key) return `e${event.projection_key}`
  return event.seq ? `e${event.session_id}:${event.source_seq ?? event.seq}` : undefined
}

// Enough of a message to recognise it by, in a quote and for the agent.
export function replyExcerpt(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > EXCERPT_CHARS ? `${trimmed.slice(0, EXCERPT_CHARS).trimEnd()}…` : trimmed
}

export function messageReply(message: ChatMessage): ReplyTarget | undefined {
  return message.blocks?.find((block) => block.type === 'reply')
}
