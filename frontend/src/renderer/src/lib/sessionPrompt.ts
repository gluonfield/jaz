import type { SubmitTurn } from '@/lib/api/canonicalThreadTypes'
import { newThreadRequestID, submitThreadTurn } from '@/lib/api/canonicalThreads'
import { isCloudApiSession } from '@/lib/api/client'
import { uploadSessionFiles } from '@/lib/api/sessions'
import type { Attachment, QueuedMessageInput } from '@/lib/api/types'
import { normalizeQueuedMessageInput } from '@/lib/sessionQueue'
import { preparedSendMessage, type SendMessageOptions } from '@/lib/sendMessage'
import { telemetry } from '@/lib/telemetry'

interface AppendedSessionPrompt {
  message: QueuedMessageInput
  attachments: Attachment[]
  clientRequestId: string
}

interface PromptDelivery {
  cloudRunId?: string
  modelProfileId?: string
  clientRequestId?: string
  mode?: SubmitTurn['mode']
  beforeSend?: () => Promise<void>
}

export async function appendSessionPrompt(
  sessionId: string,
  text: string,
  options: SendMessageOptions,
  delivery: PromptDelivery = {},
): Promise<AppendedSessionPrompt | null> {
  const clientRequestId = delivery.clientRequestId ?? newThreadRequestID()
  const runId = delivery.cloudRunId ?? (isCloudApiSession() ? sessionId : undefined)
  const uploaded = await uploadSessionFiles(sessionId, options.files ?? [], runId)
  const prepared = preparedSendMessage(options, uploaded)
  const prompt = normalizeQueuedMessageInput({
    text,
    contexts: prepared.contexts,
    attachment_ids: prepared.attachments.map((attachment) => attachment.id),
    plan_requested: options.planRequested,
    goal_requested: options.goalRequested,
  })
  if (!prompt) return null
  await delivery.beforeSend?.()
  const receipt = await submitThreadTurn(sessionId, {
    ...prompt,
    mode: delivery.mode,
    client_request_id: clientRequestId,
    model_profile_id: delivery.modelProfileId,
  })
  telemetry.messageSent({
    queued: receipt.queued,
    planRequested: Boolean(prompt.plan_requested),
    goalRequested: Boolean(prompt.goal_requested),
    attachmentCount: prompt.attachment_ids?.length ?? 0,
  })
  return { message: prompt, attachments: prepared.attachments, clientRequestId }
}
