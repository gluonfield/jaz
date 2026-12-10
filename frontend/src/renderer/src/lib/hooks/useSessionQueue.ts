import { threadCapabilities } from '@/lib/api/canonicalThreads'
import { isCloudApiSession } from '@/lib/api/client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef } from 'react'
import { useToast } from '@/components/ui/toast'
import { mutateSessionQueue, queuedMessages, sessionQueueQuery, type QueueMutation } from '@/lib/api/sessions'
import type { QueuedMessage, Session, SessionMessages } from '@/lib/api/types'
import { useQueueAppender } from '@/lib/hooks/useQueueAppender'
import { keys } from '@/lib/query/keys'
import { normalizeQueuedMessagesForDisplay } from '@/lib/sessionQueue'
import type { SendMessageHandler } from '@/lib/sendMessage'

export function useSessionQueue({
  sessionId,
  session,
  cloudQueue,
  acpState,
  streaming,
  onSend,
}: {
  sessionId: string
  session?: Session
  cloudQueue?: QueuedMessage[]
  acpState?: string
  streaming: boolean
  onSend: SendMessageHandler
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const mutationChain = useRef<Promise<void>>(Promise.resolve())
  const isCloud = session?.backend === 'cloud'
  const canonical = Boolean(threadCapabilities(isCloud).queue_mutations)
  const directCloud = isCloudApiSession()
  const machineTurn = session?.runtime_ref?.execution_mode === 'local_acp'
  const embeddedQueue = isCloud && directCloud && cloudQueue !== undefined
  const localOnly = isCloud && !directCloud && (cloudQueue !== undefined || machineTurn)
  const queue = useQuery({
    ...sessionQueueQuery(sessionId, localOnly),
    enabled: Boolean(session) && canonical && !embeddedQueue,
  })
  const snapshot = embeddedQueue ? undefined : queue.data
  const queuedPrompts = normalizeQueuedMessagesForDisplay(
    (snapshot ? queuedMessages(snapshot) : cloudQueue) ?? session?.queued_messages ?? [],
  )
  const running = isSessionRunning({ session, acpState, streaming })
  const scope = localOnly ? (snapshot ? 'local' : 'cloud') : undefined
  const canSteer = canonical && running && (snapshot?.can_steer ?? (isCloud && !machineTurn))

  useEffect(() => {
    mutationChain.current = Promise.resolve()
  }, [sessionId])

  const mutateQueue = useCallback((mutation: QueueMutation) => {
    const run = async () => {
      try {
        const updated = await mutateSessionQueue(sessionId, mutation, { isCloud, scope })
        if (updated.kind === 'canonical') {
          if (updated.queue) {
            if (embeddedQueue || scope === 'cloud') {
              const prompts = queuedMessages(updated.queue)
              queryClient.setQueryData<SessionMessages>(keys.sessionMessages(sessionId), (prev) =>
                prev ? { ...prev, cloud_queue: prompts } : prev,
              )
            } else {
              const local = scope === 'local'
              queryClient.setQueryData(keys.sessionQueue(sessionId, local), local && updated.queue.queue.length === 0 ? null : updated.queue)
            }
          }
        } else {
          queryClient.setQueryData<SessionMessages>(keys.sessionMessages(sessionId), (prev) =>
            prev ? { ...prev, session: { ...prev.session, ...updated.session } } : prev,
          )
        }
        void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
        if (isCloud || mutation.op === 'steer') void queryClient.invalidateQueries({ queryKey: keys.sessionMessages(sessionId) })
        queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
      } catch (error) {
        void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
        queryClient.invalidateQueries({ queryKey: keys.sessionMessages(sessionId) })
        throw error
      }
    }
    const next = mutationChain.current.then(run, run)
    mutationChain.current = next.catch(() => undefined)
    return next
  }, [embeddedQueue, isCloud, scope, queryClient, sessionId])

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
    sessionRunning: running,
    onSend,
    onQueuePrompt: queuePrompt,
    onQueueAction: queueAction,
    onSteerQueuedPrompt: canSteer ? steerPrompt : undefined,
    onDeleteQueuedPrompt: deletePrompt,
    onEditQueuedPrompt: editPrompt,
    onReorderQueuedPrompts: reorderPrompts,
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
