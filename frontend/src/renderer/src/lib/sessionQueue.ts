import type { MessageContext, Queue, QueuedTurn } from '@/lib/api/canonicalThreadTypes'
import type { ChatMessage, QueuedAction, QueuedMessageInput } from '@/lib/api/types'
import { hasMessageContextContent, normalizeBrowserAnnotation } from '@/lib/messageContext'
import { isRecordedSend } from '@/lib/outbox'

export function visibleSessionQueue(snapshot: Partial<Queue>, transcript: ChatMessage[]) {
  // Queue and pending steers share turn IDs. The transcript identifies a send by actor and request ID.
  const shown = new Set<string>()
  const project = (rows: QueuedTurn[]) => rows.flatMap(({ id, message, actor_user_id, client_request_id }) => {
    if (!id || shown.has(id)) return []
    if (client_request_id && transcript.some((item) => isRecordedSend(item, client_request_id, actor_user_id))) return []
    const prompt = normalizeQueuedMessageInput(message)
    if (!prompt) return []
    shown.add(id)
    return [{ ...prompt, id }]
  })
  return { pendingSteers: project(snapshot.pending_steers ?? []), prompts: project(snapshot.queue ?? []) }
}

export function normalizeQueuedMessageInput(prompt: QueuedTurn['message']): QueuedMessageInput | null {
  if (prompt.action) return queuedActionMessage(prompt.action, prompt.text)
  const text = prompt.text.trim() || (prompt.images?.length ? 'Image' : '')
  const contexts = normalizeContexts(prompt.contexts)
  const legacyQuotes = (prompt.quotes ?? []).map((quote) => quote.trim()).filter(Boolean)
  const attachmentIds = (prompt.attachment_ids ?? []).map((id) => id.trim()).filter(Boolean)
  if (!text && !hasMessageContextContent(contexts) && legacyQuotes.length === 0 && attachmentIds.length === 0) {
    return null
  }
  return {
    text,
    ...(contexts.length || legacyQuotes.length
      ? { contexts: [...legacyQuotes.map((text) => ({ type: 'selection' as const, text })), ...contexts] }
      : {}),
    ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}),
    ...(prompt.plan_requested ? { plan_requested: true } : {}),
    ...(prompt.goal_requested ? { goal_requested: true } : {}),
  }
}

export function queuedActionMessage(action: QueuedAction, label = '') {
  return { action, text: label.trim() || queuedActionLabel(action) }
}

function normalizeContexts(contexts: MessageContext[] = []): NonNullable<QueuedMessageInput['contexts']> {
  return contexts.flatMap<NonNullable<QueuedMessageInput['contexts']>[number]>((context) => {
    if (context.type === 'selection') {
      const text = context.text?.trim()
      if (!text) return []
      return [{ type: 'selection' as const, text, comment: context.comment?.trim() || undefined }]
    }
    if (context.type === 'canvas') {
      const id = context.id?.trim()
      const page = context.page?.trim() || (id ? 'page-1' : undefined)
      return page ? [{ type: 'canvas' as const, page, id, text: context.text ?? '' }] : []
    }
    const { id, text, role, request_id } = context
    if (id && text?.trim()) {
      if (context.type === 'app') return [{ type: 'app', id, text }]
      if (context.type === 'reply' && (role === 'user' || role === 'assistant')) return [{ type: 'reply', id, role, text }]
      if (context.type === 'voice' && request_id) return [{ type: 'voice', id, request_id, text }]
    }
    if (context.type !== 'browser_annotation' || !context.browser_annotation) return []
    const annotation = normalizeBrowserAnnotation(context.browser_annotation)
    return annotation ? [{ type: 'browser_annotation' as const, browser_annotation: annotation }] : []
  })
}

function queuedActionLabel(action: QueuedAction): string {
  switch (action) {
    case 'archive':
      return 'Archive thread'
    case 'unarchive':
      return 'Unarchive thread'
    case 'compact':
      return 'Compact'
    case 'repo/commit':
      return 'Commit changes'
    case 'repo/push':
      return 'Push branch'
    case 'repo/merge':
      return 'Hand off to main'
    case 'repo/merge-from-main':
      return 'Update from main'
    case 'repo/restore-worktree':
      return 'Restore worktree'
  }
}
