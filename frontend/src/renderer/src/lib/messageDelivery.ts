import type { QueryClient } from '@tanstack/react-query'
import type { Queue, QueuedTurn } from '@/lib/api/canonicalThreadTypes'
import { newThreadRequestID, submitThreadTurn, threadPath } from '@/lib/api/canonicalThreads'
import { post } from '@/lib/api/client'
import { ApiError } from '@/lib/api/response'
import { compactSession, uploadSessionFiles } from '@/lib/api/sessions'
import { telemetry } from '@/lib/telemetry'
import type { Attachment, OutboxEntry, SessionMessages } from '@/lib/api/types'
import { userInputMessageBlocks } from '@/lib/messageBlocks'
import {
  isRecordedSend,
  patchOutboxMessage,
  putOutboxMessage,
  removeOutboxMessages,
  sameSender,
  type OutboxChatMessage,
  type OutboxSend,
} from '@/lib/outbox'
import { keys } from '@/lib/query/keys'
import { preparedSendMessage, type SendMessageOptions } from '@/lib/sendMessage'

export function newOutboxSend(text: string, options: SendMessageOptions, baselineMessageSeq: number): OutboxSend {
  return {
    id: newThreadRequestID(),
    state: 'sending',
    baselineMessageSeq,
    text,
    options,
    uploaded: [],
    message: sentMessage(text, options, [], new Date().toISOString()),
  }
}

function sentMessage(text: string, options: SendMessageOptions, uploaded: Attachment[], at: string): OutboxChatMessage {
  const { contexts, attachments } = preparedSendMessage(options, uploaded)
  return {
    role: 'user',
    content: text,
    created_at: at,
    blocks: userInputMessageBlocks(text, contexts, attachments),
  }
}

type Acceptance = 'accepted' | 'refused' | 'unconfirmed'

export async function deliverMessage({
  queryClient,
  sessionId,
  entry,
  actor,
  cloudRunId,
  signal,
}: {
  queryClient: QueryClient
  sessionId: string
  entry: OutboxSend
  actor?: string
  cloudRunId?: string
  signal: AbortSignal
}): Promise<{ acceptance: Acceptance; error?: string }> {
  const { id, text, options } = entry
  putOutboxMessage(sessionId, { ...entry, state: 'sending', error: undefined })
  let outcome: Acceptance = 'refused'
  const compact = !cloudRunId && text === '/compact'
  let refreshQueue = false
  let error: string | undefined
  try {
    let uploaded = entry.uploaded
    const files = options.files ?? []
    if (files.length) {
      uploaded = await uploadSessionFiles(sessionId, files, cloudRunId, signal)
      // A retry sends what is already uploaded.
      const sent = { ...options, files: [] }
      patchOutboxMessage(sessionId, id, {
        options: sent,
        uploaded,
        message: sentMessage(text, sent, uploaded, entry.message.created_at),
      })
    }
    const prepared = preparedSendMessage(options, uploaded)
    outcome = 'unconfirmed'
    if (compact) {
      await compactSession(sessionId)
    } else {
      const receipt = await submitThreadTurn(sessionId, {
        text,
        client_request_id: id,
        plan_requested: options.planRequested,
        goal_requested: options.goalRequested,
        attachment_ids: prepared.attachments.map(({ id }) => id),
        contexts: prepared.contexts,
      }, signal)
      const pending = receipt.turn.status === 'pending'
      if (pending) {
        queryClient.setQueryData<OutboxEntry[]>(keys.sessionOutbox(sessionId), (previous = []) => [
          ...previous.filter((item) => item.client_request_id !== id),
          { client_request_id: id, text, created_at: entry.message.created_at },
        ])
      }
      refreshQueue = receipt.queued || pending
      telemetry.messageSent({
        queued: receipt.queued,
        planRequested: Boolean(options.planRequested),
        goalRequested: Boolean(options.goalRequested),
        attachmentCount: prepared.attachments.length,
      })
    }
    patchOutboxMessage(sessionId, id, { state: 'sent' })
    outcome = 'accepted'
  } catch (cause) {
    error = (cause instanceof Error && cause.message) || 'Something went wrong.'
    if (outcome === 'unconfirmed' && cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408) {
      outcome = 'refused'
    }
  }
  const queryKey = keys.sessionMessages(sessionId)
  const queueKey = keys.sessionQueue(sessionId)
  await Promise.all([
    queryClient.refetchQueries({ queryKey, exact: true }),
    (refreshQueue || outcome === 'unconfirmed') && queryClient.invalidateQueries({ queryKey: queueKey }),
  ])
  if (outcome !== 'accepted') {
    const history = queryClient.getQueryData<SessionMessages>(queryKey)
    const snapshot = queryClient.getQueryData<Queue>(queueKey) ?? history
    const matches = (turn: QueuedTurn) => turn.client_request_id === id && sameSender(turn.actor_user_id, actor)
    const recorded = history?.messages.some((message) => isRecordedSend(message, id, actor))
    const owned = queryClient.getQueryData<OutboxEntry[]>(keys.sessionOutbox(sessionId))?.some((item) => item.client_request_id === id)
    if (!owned && !recorded && !snapshot?.queue?.some(matches) && !snapshot?.pending_steers?.some(matches)) {
      patchOutboxMessage(sessionId, id, { state: 'failed', unconfirmed: outcome === 'unconfirmed', error: signal.aborted ? undefined : error })
      return { acceptance: outcome, error }
    }
  }
  if (compact) {
    removeOutboxMessages(sessionId, [id])
  } else {
    patchOutboxMessage(sessionId, id, { state: 'delivered' })
  }
  return { acceptance: 'accepted' }
}

export async function changeDelivery(queryClient: QueryClient, sessionId: string, id: string, op: 'retry' | 'discard') {
  const queryKey = keys.sessionOutbox(sessionId)
  try {
    const updated = await post<OutboxEntry[]>(threadPath(sessionId, '/outbox'), { op, client_request_id: id })
    await queryClient.cancelQueries({ queryKey })
    queryClient.setQueryData(queryKey, updated)
    removeOutboxMessages(sessionId, [id])
  } finally {
    void queryClient.invalidateQueries({ queryKey })
    void queryClient.invalidateQueries({ queryKey: keys.sessionMessages(sessionId) })
  }
}
