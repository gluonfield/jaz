import { newThreadRequestID, submitThreadTurn } from '@/lib/api/canonicalThreads'
import { isCloudApiSession } from '@/lib/api/client'
import { type QueueMutation, uploadSessionFiles } from '@/lib/api/sessions'
import type { Attachment, QueuedMessageInput } from '@/lib/api/types'
import { normalizeQueuedMessageInput } from '@/lib/sessionQueue'
import { preparedSendMessage, type SendMessageOptions } from '@/lib/sendMessage'
import { telemetry } from '@/lib/telemetry'

export interface AppendedSessionPrompt {
  message: QueuedMessageInput
  attachments: Attachment[]
  clientRequestId: string
}

interface PromptDelivery {
  isCloud?: boolean
  runId?: string
  modelProfileId?: string
  clientRequestId?: string
  enqueue?: (mutation: Extract<QueueMutation, { op: 'append' }>) => Promise<void>
  beforeSend?: () => Promise<void>
}

export async function appendSessionPrompt(
  sessionId: string,
  text: string,
  options: SendMessageOptions,
  delivery: PromptDelivery = {},
): Promise<AppendedSessionPrompt | null> {
  const isCloud = isCloudApiSession() || delivery.isCloud || Boolean(delivery.modelProfileId)
  const clientRequestId = delivery.clientRequestId ?? newThreadRequestID()
  const runId = delivery.runId || sessionId
  const uploaded = await uploadSessionFiles(sessionId, options.files ?? [], isCloud ? runId : undefined)
  const prepared = preparedSendMessage(options, uploaded)
  const prompt = normalizeQueuedMessageInput({
    text,
    contexts: prepared.contexts,
    attachment_ids: prepared.attachments.map((attachment) => attachment.id),
    plan_requested: options.planRequested,
    goal_requested: options.goalRequested,
  })
  if (!prompt) return null
  let queued = true
  if (delivery.enqueue) {
    await delivery.enqueue({ op: 'append', message: prompt, clientRequestId })
  } else {
    await delivery.beforeSend?.()
    const receipt = await submitThreadTurn(sessionId, {
      ...prompt,
      client_request_id: clientRequestId,
      model_profile_id: delivery.modelProfileId,
    })
    queued = receipt.queued
  }
  telemetry.messageSent({
    queued,
    planRequested: Boolean(prompt.plan_requested),
    goalRequested: Boolean(prompt.goal_requested),
    attachmentCount: prompt.attachment_ids?.length ?? 0,
  })
  return { message: prompt, attachments: prepared.attachments, clientRequestId }
}
