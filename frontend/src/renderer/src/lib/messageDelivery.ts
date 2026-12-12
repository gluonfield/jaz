import type { QueryClient } from '@tanstack/react-query'
import { newThreadRequestID } from '@/lib/api/canonicalThreads'
import { createCloudTurn } from '@/lib/api/cloudThreads'
import { uploadCloudFile } from '@/lib/api/cloudUploads'
import { ApiError } from '@/lib/api/response'
import { uploadSessionAttachment } from '@/lib/api/sessions'
import { streamSessionMessage, type AgentStreamEvent } from '@/lib/api/stream'
import type { Attachment, SessionMessages } from '@/lib/api/types'
import { userInputMessageBlocks } from '@/lib/messageBlocks'
import {
  isRecordedSend,
  patchOutboxMessage,
  putOutboxMessage,
  removeOutboxMessages,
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

export function deliverMessage({
  queryClient,
  sessionId,
  entry,
  cloudRunId,
  signal,
  onEvent,
}: {
  queryClient: QueryClient
  sessionId: string
  entry: OutboxSend
  cloudRunId?: string
  signal: AbortSignal
  onEvent: (event: AgentStreamEvent) => void
}): { acceptance: Promise<Acceptance>; settled: Promise<string | undefined> } {
  const { id, text, options } = entry
  const { promise: acceptance, resolve: accept } = Promise.withResolvers<Acceptance>()
  putOutboxMessage(sessionId, { ...entry, state: 'sending', error: undefined })
  const received = () => patchOutboxMessage(sessionId, id, { state: 'sent' })
  const settled = (async () => {
    let outcome: Acceptance = 'refused'
    let transcriptOmitted = false
    let error: string | undefined
    try {
      let uploaded = entry.uploaded
      const files = options.files ?? []
      if (files.length) {
        uploaded = [...uploaded, ...await Promise.all(files.map((file) =>
          cloudRunId ? uploadCloudFile(cloudRunId, file, { signal }) : uploadSessionAttachment(sessionId, file, signal),
        ))]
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
      if (cloudRunId) {
        await createCloudTurn(sessionId, {
          text,
          client_request_id: id,
          plan_requested: options.planRequested,
          goal_requested: options.goalRequested,
          uploads: prepared.attachments,
          contexts: prepared.contexts,
          signal,
        })
        received()
        outcome = 'accepted'
        accept(outcome)
      } else {
        await streamSessionMessage({
          sessionId,
          message: text,
          clientRequestId: id,
          contexts: prepared.contexts,
          attachmentIds: prepared.attachments.map((attachment) => attachment.id),
          planRequested: options.planRequested,
          goalRequested: options.goalRequested,
          signal,
          onResponse: received,
          onEvent: (event) => {
            if (event.type === 'accepted') {
              transcriptOmitted = event.transcript_omitted === true
              outcome = 'accepted'
              accept(outcome)
            }
            onEvent(event)
          },
        })
      }
    } catch (cause) {
      error = (cause instanceof Error && cause.message) || 'Something went wrong.'
      if (outcome === 'unconfirmed' && cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408) {
        outcome = 'refused'
      }
    }
    const queryKey = keys.sessionMessages(sessionId)
    await queryClient.refetchQueries({ queryKey, exact: true })
    const history = queryClient.getQueryData<SessionMessages>(queryKey)
    if (outcome !== 'accepted' && !history?.messages.some((message) => isRecordedSend(message, id))) {
      patchOutboxMessage(sessionId, id, { state: 'failed', error: signal.aborted ? undefined : error })
      accept(outcome)
      return error
    }
    accept('accepted')
    if (transcriptOmitted) {
      removeOutboxMessages(sessionId, [id])
    } else {
      patchOutboxMessage(sessionId, id, { state: 'delivered' })
    }
    return outcome === 'accepted' ? error : undefined
  })()
  return { acceptance, settled }
}
