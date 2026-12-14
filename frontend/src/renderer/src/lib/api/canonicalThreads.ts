import { apiServerCapabilities, isCloudApiSession, post, put } from '@/lib/api/client'
import type { Capabilities, SubmitTurn, TurnSubmission } from '@/lib/api/canonicalThreadTypes'
import { currentCloudAccount } from '@/lib/cloudAccount'
import type { MessageReactions } from '@/lib/reactions'

export function threadCapabilities(cloud = isCloudApiSession()): Capabilities {
  return cloud && !isCloudApiSession() ? currentCloudAccount().capabilities : apiServerCapabilities()
}

export function threadHistoryTransport(source: 'attached' | 'direct' | undefined, cachedCloud: boolean) {
  return {
    canonical: Boolean(source || cachedCloud || threadCapabilities().pagination),
    preferMirror: source === 'attached' || (cachedCloud && !isCloudApiSession()),
  }
}

export function threadPath(id?: string, suffix = ''): string {
  return id ? `/v1/threads/${encodeURIComponent(id)}${suffix}` : '/v1/threads'
}

export function legacySessionPath(id: string, suffix = ''): string {
  return `/v1/sessions/${encodeURIComponent(id)}${suffix}`
}

export function threadReadPath(id: string, suffix: string, feature: keyof Capabilities, cloud = isCloudApiSession()): string {
  return cloud || threadCapabilities()[feature]
    ? threadPath(id, suffix)
    : legacySessionPath(id, suffix)
}

export function newThreadRequestID(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function submitThreadTurn(id: string, input: SubmitTurn, signal?: AbortSignal) {
  return post<TurnSubmission>(threadPath(id, '/turns'), { ...input, mode: input.mode ?? 'steer' }, signal)
}

interface ThreadStatePatch {
  pinned?: boolean
  archived?: boolean
  unread?: boolean
  last_read_seq?: number
}

export function updateThreadUserState(threadId: string, patch: ThreadStatePatch) {
  return put<void>(threadPath(threadId, '/user-state'), patch)
}

export function setMessageReaction(threadId: string, messageId: string, emoji: string, action: 'add' | 'remove') {
  return post<MessageReactions>(threadPath(threadId, `/messages/${encodeURIComponent(messageId)}/reactions`), { emoji, action })
}
