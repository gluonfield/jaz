import type { QueryClient } from '@tanstack/react-query'
import { newThreadRequestID } from '@/lib/api/canonicalThreads'
import { createCloudTurn } from '@/lib/api/cloudThreads'
import { uploadCloudFile } from '@/lib/api/cloudUploads'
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

// Acceptance can come from the send response or from a durable transcript row.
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
}): { accepted: Promise<boolean>; finished: Promise<void>; settled: Promise<void> } {
  const { id, text, options } = entry
  let transcriptOmitted = false
  putOutboxMessage(sessionId, { ...entry, state: 'sending', error: undefined })
  const started = (async () => {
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
      // Keep the sent message in the outbox until its saved row is loaded:
      // Cloud turns may still be queueing or syncing when the first refetch runs.
      const done = Promise.resolve()
      return { received: done, accepted: done, finished: done }
    }
    return streamSessionMessage({
      sessionId,
      message: text,
      clientRequestId: id,
      contexts: prepared.contexts,
      attachmentIds: prepared.attachments.map((attachment) => attachment.id),
      planRequested: options.planRequested,
      goalRequested: options.goalRequested,
      signal,
      onEvent: (event) => {
        if (event.type === 'accepted') transcriptOmitted = event.transcript_omitted === true
        onEvent(event)
      },
    })
  })()
  const response = started.then((stream) => stream.finished)
  const queryKey = keys.sessionMessages(sessionId)
  const refreshed = response.catch(() => undefined).then(() => queryClient.refetchQueries({ queryKey }))
  const acceptance = started.then(async (stream) => {
    await stream.received
    patchOutboxMessage(sessionId, id, { state: 'sent' })
    await stream.accepted
  }).then(
    () => 'acknowledged' as const,
    async (error: Error): Promise<'recorded' | 'failed'> => {
      await refreshed
      const history = queryClient.getQueryData<SessionMessages>(queryKey)
      if (history?.messages.some((message) => isRecordedSend(message, id))) return 'recorded'
      patchOutboxMessage(sessionId, id, { state: 'failed', error: signal.aborted ? undefined : error.message })
      return 'failed'
    },
  )
  const finished = response.catch(async (error: unknown) => {
    if (await acceptance !== 'recorded') throw error
  })
  const settled = finished.catch(() => undefined).then(async () => {
    await refreshed
    if (await acceptance === 'failed') return
    if (transcriptOmitted) {
      removeOutboxMessages(sessionId, [id])
    } else {
      patchOutboxMessage(sessionId, id, { state: 'delivered' })
    }
  })
  return { accepted: acceptance.then((state) => state !== 'failed'), finished, settled }
}
