import { newThreadRequestID } from '@/lib/api/canonicalThreads'
import type { InitialMessage } from '@/lib/api/canonicalThreadTypes'
import { createSession, createsWithOpeningTurn, type CreateSessionInput } from '@/lib/api/sessions'
import { userInputMessageBlocks } from '@/lib/messageBlocks'
import type { PendingUserMessage } from '@/lib/outbox'
import type { SendMessageOptions } from '@/lib/sendMessage'
import { appendSessionPrompt } from '@/lib/sessionPrompt'

export interface InitialSessionPrompt extends PendingUserMessage {
  sessionId: string
}

export interface OpeningAttempt {
  fingerprint: string
  requestId: string
}

declare module '@tanstack/history' {
  interface HistoryState {
    initialSessionPrompt?: InitialSessionPrompt
  }
}

async function inlineOpening(text: string, options: SendMessageOptions): Promise<InitialMessage | undefined> {
  if (options.contexts?.length || options.attachments?.length || options.planRequested || options.goalRequested) return
  const files = options.files ?? []
  if (files.length > 5 || files.some((file) =>
    file.size > 3 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type),
  )) return
  if (files.reduce((size, file) => size + file.size, 0) > 5 * 1024 * 1024) return
  const images = await Promise.all(files.map(async (file) => ({
    media_type: file.type,
    base64: new Uint8Array(await file.arrayBuffer()).toBase64(),
  })))
  if (images.length) return { text, images }
  if (text.trim()) return { text }
}

export async function submitNewSession(
  input: CreateSessionInput,
  text: string,
  options: SendMessageOptions,
  open: (prompt: InitialSessionPrompt) => void,
  attempt?: { current: OpeningAttempt | undefined },
): Promise<void> {
  const at = new Date().toISOString()
  const initial = createsWithOpeningTurn(input) ? await inlineOpening(text, options) : undefined
  if (initial) {
    const fingerprint = JSON.stringify([input, initial])
    const requestId = attempt?.current?.fingerprint === fingerprint ? attempt.current.requestId : newThreadRequestID()
    if (attempt) attempt.current = { fingerprint, requestId }
    const session = await createSession(input, { message: initial, requestId })
    if (attempt) attempt.current = undefined
    open({
      sessionId: session.id,
      baselineMessageSeq: 0,
      message: { role: 'user', content: text, blocks: userInputMessageBlocks(text, [], []), created_at: at },
    })
    return
  }
  const canonicalCloud = input.backend === 'cloud' || input.execution_mode === 'local_acp'
  const fingerprint = JSON.stringify([input, text, (options.files ?? []).map(({ name, size, lastModified }) => [name, size, lastModified]), options.contexts, options.attachments, options.goalRequested, options.planRequested])
  const requestId = canonicalCloud
    ? attempt?.current?.fingerprint === fingerprint ? attempt.current.requestId : newThreadRequestID()
    : undefined
  if (attempt && requestId) attempt.current = { fingerprint, requestId }
  const session = await createSession(input, requestId ? { requestId } : undefined)
  const appended = await appendSessionPrompt(session.id, text, options, 'initial', undefined, {
    isCloud: session.backend === 'cloud',
    runId: session.run_id || session.id,
    modelProfileId: input.model_profile_id,
    clientRequestId: requestId,
  })
  if (attempt) attempt.current = undefined
  if (!appended) throw new Error('Cannot start a session without a message')
  open({
    sessionId: session.id,
    baselineMessageSeq: 0,
    message: {
      role: 'user',
      content: appended.message.text,
      blocks: userInputMessageBlocks(appended.message.text, appended.message.contexts, appended.attachments),
      created_at: at,
    },
  })
}
