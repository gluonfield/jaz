import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { isCloudApiSession } from '@/lib/api/client'
import type { ChatMessage, SessionMessages } from '@/lib/api/types'
import { currentCloudAccount } from '@/lib/cloudAccount'
import { deliverMessage, newOutboxSend } from '@/lib/messageDelivery'
import {
  outbox,
  outboxTranscript,
  removeOutboxMessages,
  useOutbox,
  type OutboxSend,
  type PendingUserMessage,
} from '@/lib/outbox'
import { invalidateSessionTurnQueries } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import type { SendMessageHandler } from '@/lib/sendMessage'
const NO_MESSAGES: ChatMessage[] = []

// Sends a thread's messages and reads them back: `messages` is the loaded
// history with every message still on its way to it, or refused, in place.
export function useLiveSessionSend({
  sessionId,
  onCriticalError,
  history,
  initialPrompt,
}: {
  sessionId: string
  onCriticalError: (message: string) => void
  history?: SessionMessages
  // The message a new thread was started with, already accepted.
  initialPrompt?: PendingUserMessage
}) {
  const queryClient = useQueryClient()
  const sendRef = useRef<AbortController | null>(null)
  const isCloud = history?.session.backend === 'cloud' || isCloudApiSession()
  const actor = isCloud ? currentCloudAccount().user?.id : undefined
  const sends = useOutbox(sessionId)
  const pending = sends.findLast((item) => item.state === 'sending' || item.state === 'sent')
  const transcript = useMemo(
    () => outboxTranscript(
      history?.messages ?? NO_MESSAGES,
      initialPrompt ? [{ ...initialPrompt, state: 'delivered' }, ...sends] : sends,
      actor,
    ),
    [actor, history?.messages, initialPrompt, sends],
  )

  useEffect(() => removeOutboxMessages(sessionId, transcript.settled), [sessionId, transcript])

  const deliver = useCallback(async (entry: OutboxSend) => {
    const controller = new AbortController()
    sendRef.current = controller
    const { acceptance, error } = await deliverMessage({
      queryClient,
      sessionId,
      entry,
      actor,
      cloudRunId: isCloud ? history?.session.run_id || sessionId : undefined,
      signal: controller.signal,
    })
    if (error && !controller.signal.aborted) onCriticalError(error)
    void queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
    invalidateSessionTurnQueries(queryClient, sessionId, isCloud)
    if (sendRef.current === controller) sendRef.current = null
    return acceptance
  }, [actor, isCloud, history?.session.run_id, onCriticalError, queryClient, sessionId])

  const send = useCallback<SendMessageHandler>((text, options = {}, restoreDraft) => {
    const loaded = queryClient.getQueryData<SessionMessages>(keys.sessionMessages(sessionId))
    const entry = newOutboxSend(text, options, loaded?.messages.at(-1)?.seq ?? 0)
    const acceptance = deliver(entry)
    if (!restoreDraft) return
    return acceptance.then((outcome) => {
      if (outcome === 'refused' && restoreDraft()) removeOutboxMessages(sessionId, [entry.id])
    })
  }, [deliver, queryClient, sessionId])

  const retry = useCallback((id: string) => {
    const failed = outbox(sessionId).find((item) => item.id === id && item.state === 'failed')
    if (failed) void deliver(failed)
  }, [deliver, sessionId])

  const discard = useCallback((id: string) => removeOutboxMessages(sessionId, [id]), [sessionId])

  const abort = useCallback(() => {
    sendRef.current?.abort()
  }, [])

  return { pending, messages: transcript.messages, send, retry, discard, abort }
}
