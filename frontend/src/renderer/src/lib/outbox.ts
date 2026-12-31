import { useSyncExternalStore } from 'react'
import type { OutboxEntry } from '@/lib/api/sessions'
import type { Attachment, ChatMessage } from '@/lib/api/types'
import type { SendMessageOptions } from '@/lib/sendMessage'

export type TranscriptMessage = ChatMessage & { outbox?: { id: string; savedAt?: string } }

// Request IDs are scoped to the sender and survive the optimistic row's
// temporary sequence number being replaced by the server's.
export function transcriptMessageKey(message: TranscriptMessage): string {
  const id = message.outbox?.id ?? message.client_message_id
  return id ? `send:${message.actor_user_id ?? ''}:${id}` : `message:${message.seq}`
}

export type OutboxChatMessage = Omit<ChatMessage, 'seq' | 'role' | 'delivery'> & { role: 'user' }

export interface PendingUserMessage {
  id: string
  baselineMessageSeq: number
  message: OutboxChatMessage
}

export interface OutboxMessage extends PendingUserMessage {
  state: 'sending' | 'sent' | 'delivered' | 'failed'
  error?: string
}

// What a send needs to go out again.
export interface OutboxSend extends OutboxMessage {
  text: string
  options: SendMessageOptions
  uploaded: Attachment[]
}

export function pendingChatMessage({ id, message }: PendingUserMessage, seq = 0): ChatMessage {
  return { ...message, seq, from_user: true, client_message_id: id }
}

export function sameSender(a?: string, b?: string): boolean {
  return !a || !b || a === b
}

export function isRecordedSend(message: ChatMessage, id: string, actor?: string): boolean {
  return message.role === 'user' && message.from_user === true &&
    message.client_message_id === id && sameSender(message.actor_user_id, actor)
}

export function outboxTranscript(
  messages: ChatMessage[],
  outbox: OutboxMessage[],
  actor?: string,
  durable: OutboxEntry[] = [],
): { messages: TranscriptMessage[]; settled: string[] } {
  const out: TranscriptMessage[] = messages.slice()
  const claimed = new Set<number>()
  const settled: string[] = []
  let seq = (messages.at(-1)?.seq ?? 0) + 1_000_000
  for (const entry of outbox) {
    let index = messages.findIndex((message, at) => !claimed.has(at) && isRecordedSend(message, entry.id, actor))
    // Older servers may omit the ID. Settling a failed send requires its receipt.
    if (index === -1 && entry.state !== 'failed') {
      const text = entry.message.content.trim()
      index = messages.findIndex((message, at) =>
        !claimed.has(at) &&
        !message.client_message_id &&
        message.seq > entry.baselineMessageSeq &&
        message.role === 'user' &&
        message.from_user === true &&
        sameSender(message.actor_user_id, actor) &&
        message.content.trim() === text &&
        matchingQuotes(entry.message.blocks, message.blocks),
      )
    }
    if (index !== -1) {
      claimed.add(index)
      // The send time stays the turn's start while its turn streams: the saved
      // row is stamped later than the turn's first events.
      if (entry.state === 'delivered' || entry.state === 'failed') settled.push(entry.id)
      else out[index] = {
        ...messages[index], created_at: entry.message.created_at,
        outbox: { id: entry.id, savedAt: messages[index].created_at },
      }
      continue
    }
    const message = { ...pendingChatMessage(entry, seq++), outbox: { id: entry.id } }
    if (actor) message.actor_user_id = actor
    out.push(entry.state === 'sending' || entry.state === 'failed'
      ? { ...message, delivery: { id: entry.id, state: entry.state, error: entry.error } }
      : message)
  }
  for (const entry of durable) {
    const id = entry.client_request_id
    const index = out.findIndex((row) => isRecordedSend(row, id, actor))
    const delivery: ChatMessage['delivery'] = { id, state: entry.error ? 'failed' : 'pending', error: entry.error }
    if (index !== -1) {
      out[index] = { ...out[index], delivery }
    } else {
      out.push({
        seq: seq++, role: 'user', from_user: true, actor_user_id: actor, client_message_id: id,
        created_at: entry.created_at, content: entry.text, blocks: [], delivery,
      })
    }
  }
  return { messages: out, settled }
}

function matchingQuotes(draft: ChatMessage['blocks'], saved: ChatMessage['blocks']): boolean {
  const quotes = draft?.filter((block) => block.type === 'quote') ?? []
  const other = saved?.filter((block) => block.type === 'quote') ?? []
  return quotes.length === other.length && quotes.every((quote, i) =>
    quote.text === other[i].text && (quote.comment ?? '') === (other[i].comment ?? ''),
  )
}

// Outboxes outlive the thread view: a message sent just before the person
// opens another thread is still there, with its outcome, when they come back.
const boxes = new Map<string, OutboxSend[]>()
const listeners = new Set<() => void>()
const NONE: OutboxSend[] = []

function write(sessionId: string, next: OutboxSend[]) {
  if (next.length) boxes.set(sessionId, next)
  else boxes.delete(sessionId)
  for (const listener of listeners) listener()
}

export function outbox(sessionId: string): OutboxSend[] {
  return boxes.get(sessionId) ?? NONE
}

export function putOutboxMessage(sessionId: string, entry: OutboxSend) {
  const current = outbox(sessionId)
  write(sessionId, current.some((item) => item.id === entry.id)
    ? current.map((item) => (item.id === entry.id ? entry : item))
    : [...current, entry])
}

export function patchOutboxMessage(sessionId: string, id: string, patch: Partial<OutboxSend>) {
  const current = outbox(sessionId)
  if (current.some((item) => item.id === id)) {
    write(sessionId, current.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }
}

export function removeOutboxMessages(sessionId: string, ids: string[]) {
  const current = outbox(sessionId)
  const next = current.filter((item) => !ids.includes(item.id))
  if (next.length !== current.length) write(sessionId, next)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useOutbox(sessionId: string): OutboxSend[] {
  return useSyncExternalStore(subscribe, () => outbox(sessionId), () => outbox(sessionId))
}
