import { threadCapabilities } from '@/lib/api/canonicalThreads'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef } from 'react'
import { useToast } from '@/components/ui/toast'
import { mutateSessionQueue, queuedMessages, sessionQueueQuery, type QueueMutation } from '@/lib/api/sessions'
import type { SessionMessages, Session } from '@/lib/api/types'
import { useQueueAppender } from '@/lib/hooks/useQueueAppender'
import { keys } from '@/lib/query/keys'
import { normalizeQueuedMessagesForDisplay } from '@/lib/sessionQueue'
import type { SendMessageHandler } from '@/lib/sendMessage'

export function useSessionQueue({
  sessionId,
  session,
  history,
  acpState,
  streaming,
  onSend,
}: {
  sessionId: string
  session?: Session
  history?: SessionMessages
  acpState?: string
  streaming: boolean
  onSend: SendMessageHandler
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const mutationChain = useRef<Promise<void>>(Promise.resolve())
  const isCloud = session?.backend === 'cloud'
  const canonical = Boolean(threadCapabilities(isCloud).queue_mutations)
  const { data: liveQueue } = useQuery({
    ...sessionQueueQuery(sessionId),
    enabled: Boolean(session) && canonical,
  })
  const snapshot = liveQueue ?? history
  const queuedPrompts = normalizeQueuedMessagesForDisplay(
    snapshot?.queue ? queuedMessages(snapshot.queue) : session?.queued_messages ?? [],
  )
  const pendingSteers = snapshot?.pending_steers
    ? queuedMessages(snapshot.pending_steers)
    : session?.pending_steer_message ? [session.pending_steer_message] : []
  const running = isSessionRunning({ session, acpState, streaming })
  const actions = snapshot?.allowed_actions

  useEffect(() => {
    mutationChain.current = Promise.resolve()
  }, [sessionId])

  const mutateQueue = useCallback((mutation: QueueMutation) => {
    const run = async () => {
      try {
        const updated = await mutateSessionQueue(sessionId, mutation)
        if (updated) queryClient.setQueryData(keys.sessionQueue(sessionId), updated)
        else void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
        void queryClient.invalidateQueries({ queryKey: keys.sessionMessages(sessionId) })
        void queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
      } catch (error) {
        void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
        queryClient.invalidateQueries({ queryKey: keys.sessionMessages(sessionId) })
        throw error
      }
    }
    const next = mutationChain.current.then(run, run)
    mutationChain.current = next.catch(() => undefined)
    return next
  }, [queryClient, sessionId])

  const showQueueError = useCallback((error: unknown) => {
    toast(`Queue update failed: ${(error as Error).message}`, 'danger')
  }, [toast])

  const { queuePrompt, queueAction } = useQueueAppender(sessionId, mutateQueue)

  const deletePrompt = useCallback((id: string) => {
    void mutateQueue({ op: 'delete', id }).catch(showQueueError)
  }, [mutateQueue, showQueueError])

  const editPrompt = useCallback((id: string, text: string) => {
    void mutateQueue({ op: 'edit', id, message: { text } }).catch(showQueueError)
  }, [mutateQueue, showQueueError])

  const reorderPrompts = useCallback((ids: string[]) => {
    void mutateQueue({ op: 'reorder', ids }).catch(showQueueError)
  }, [mutateQueue, showQueueError])

  const steerPrompt = useCallback((id: string) => {
    void mutateQueue({ op: 'steer', id }).catch((error: Error) => {
      toast(`Couldn't steer prompt: ${error.message}`, 'danger')
    })
  }, [mutateQueue, toast])

  return {
    queuedPrompts,
    pendingSteers,
    sessionRunning: running,
    onSend,
    onQueuePrompt: queuePrompt,
    onQueueAction: queueAction,
    onSteerQueuedPrompt: actions?.includes('steer') ? steerPrompt : undefined,
    onDeleteQueuedPrompt: actions?.includes('delete') ? deletePrompt : undefined,
    onEditQueuedPrompt: actions?.includes('edit') ? editPrompt : undefined,
    onReorderQueuedPrompts: actions?.includes('reorder') ? reorderPrompts : undefined,
  }
}

function isSessionRunning({
  session,
  acpState,
  streaming,
}: {
  session?: Session
  acpState?: string
  streaming: boolean
}) {
  return Boolean(
    streaming ||
      session?.status === 'running' ||
      (session?.runtime === 'acp' && ['running', 'starting'].includes(acpState ?? '')),
  )
}
