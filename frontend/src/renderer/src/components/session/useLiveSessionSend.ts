import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { threadPath } from '@/lib/api/canonicalThreads'
import { get, isCloudApiSession } from '@/lib/api/client'
import type { ChatMessage, OutboxEntry, SessionMessages } from '@/lib/api/types'
import { currentCloudAccount } from '@/lib/cloudAccount'
import { changeDelivery, deliverMessage, newOutboxSend } from '@/lib/messageDelivery'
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
  const router = useRouter()
  const sendRef = useRef<AbortController | null>(null)
  const isCloud = history?.session.backend === 'cloud' || isCloudApiSession()
  const actor = isCloud ? currentCloudAccount().user?.id : undefined
  const sends = useOutbox(sessionId)
  const machine = !isCloudApiSession() && isCloud && history?.session.runtime_ref?.execution_mode === 'local_acp'
  const { data: durable } = useQuery({
    queryKey: keys.sessionOutbox(sessionId),
    enabled: Boolean(history && (!isCloud || machine) && !isCloudApiSession()),
    queryFn: ({ signal }) => get<OutboxEntry[]>(threadPath(sessionId, '/outbox'), { signal }),
    refetchInterval: (query) => query.state.data?.some((entry) => !entry.error) ? 2_000 : false,
  })
  const pending = sends.findLast((item) => item.state === 'sending' || item.state === 'sent')
  const transcript = useMemo(
    () => outboxTranscript(
      history?.messages ?? NO_MESSAGES,
      initialPrompt ? [{ ...initialPrompt, state: 'delivered' }, ...sends] : sends,
      actor,
      durable,
    ),
    [actor, durable, history?.messages, initialPrompt, sends],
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

  const change = useCallback((id: string, op: 'retry' | 'discard') => {
    const failed = outbox(sessionId).find((item) => item.id === id && item.state === 'failed')
    if (durable?.some((item) => item.client_request_id === id) || (machine && failed?.unconfirmed && op === 'discard')) {
      void changeDelivery(queryClient, sessionId, id, op).then(() => {
        // New Chat also carries the opening bubble in the navigation entry.
        if (op === 'discard' && router.state.location.state.initialSessionPrompt?.id === id) {
          return router.navigate({ replace: true, search: true, state: (previous) => ({ ...previous, initialSessionPrompt: undefined }) })
        }
      }).catch((cause) => onCriticalError(cause.message))
    } else if (failed) {
      if (op === 'retry') void deliver(failed)
      else removeOutboxMessages(sessionId, [id])
    }
  }, [deliver, durable, machine, onCriticalError, queryClient, router, sessionId])

  const retry = useCallback((id: string) => change(id, 'retry'), [change])
  const discard = useCallback((id: string) => change(id, 'discard'), [change])

  const abort = useCallback(() => {
    sendRef.current?.abort()
  }, [])

  return { pending, messages: transcript.messages, send, retry, discard, abort }
}
