import { apiServerCapabilities, isCloudApiSession, post, put } from '@/lib/api/client'
import type { Capabilities, SubmitTurn, ThreadUserState, TurnSubmission } from '@/lib/api/canonicalThreadTypes'
import { currentCloudAccount } from '@/lib/cloudAccount'
import type { MessageReactions } from '@/lib/reactions'

export function threadCapabilities(cloud = isCloudApiSession()): Capabilities {
  return cloud && !isCloudApiSession() ? currentCloudAccount().capabilities : apiServerCapabilities()
}

export function threadPath(id?: string, suffix = ''): string {
  return id ? `/v1/threads/${encodeURIComponent(id)}${suffix}` : '/v1/threads'
}

export function newThreadRequestID(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function submitThreadTurn(id: string, input: SubmitTurn, signal?: AbortSignal) {
  return post<TurnSubmission>(threadPath(id, '/turns'), { ...input, mode: input.mode ?? 'steer' }, signal)
}

export function updateThreadUserState(threadId: string, patch: ThreadUserState) {
  return put<ThreadUserState>(threadPath(threadId, '/user-state'), patch)
}

export function setMessageReaction(threadId: string, messageId: string, emoji: string, action: 'add' | 'remove') {
  return post<MessageReactions>(threadPath(threadId, `/messages/${encodeURIComponent(messageId)}/reactions`), { emoji, action })
}
