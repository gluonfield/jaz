import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/ui/toast'
import { threadCapabilities } from '@/lib/api/canonicalThreads'
import { mutateSessionQueue, queuedMessages, sessionQueueQuery, type QueueMutation } from '@/lib/api/sessions'
import type { QueuedAction, Session, SessionMessages } from '@/lib/api/types'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import { normalizeQueuedMessagesForDisplay, queuedActionMessage } from '@/lib/sessionQueue'
import { appendSessionPrompt } from '@/lib/sessionPrompt'
import type { SendMessageHandler } from '@/lib/sendMessage'

export interface QueueAppender {
  prompt: SendMessageHandler
  actionHandler: (action: QueuedAction, label: string) => () => void
}

export function useQueueMutations(session?: Session) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const report = (error: unknown) => toast(`Queue update failed: ${error instanceof Error ? error.message : String(error)}`, 'danger')
  const { mutate, mutateAsync } = useMutation({
    mutationKey: session ? keys.sessionQueue(session.id) : [],
    scope: session && { id: `queue:${session.id}` },
    mutationFn: session && (async (mutation: QueueMutation) => {
      const updated = await mutateSessionQueue(session.id, mutation)
      if (updated) queryClient.setQueryData(keys.sessionQueue(session.id), updated)
      invalidateSessionLists(queryClient, { session: session.id })
    }),
    onError(error, mutation) {
      if (mutation.op === 'append') return
      if (mutation.op === 'steer') toast(`Couldn't steer prompt: ${error.message}`, 'danger')
      else report(error)
    },
    onSettled(_, error, mutation) {
      if (!session) return
      if (error || mutation.op === 'append') void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(session.id) })
      void queryClient.invalidateQueries({ queryKey: keys.sessionMessages(session.id) })
    },
  })
  if (!session || session.source_type === 'bot') return

  const { id } = session
  const cloud = session.backend === 'cloud' ? { isCloud: true, runId: session.run_id || id } : undefined
  const append: QueueAppender = {
    async prompt(text, options = {}) {
      try {
        await appendSessionPrompt(id, text, options, { ...cloud, enqueue: mutateAsync })
      } catch (error) {
        report(error)
        throw error
      }
    },
    actionHandler: (action, label) => () => {
      void mutateAsync({ op: 'append', message: queuedActionMessage(action, label) }).catch(report)
    },
  }
  return { append, mutate }
}

export function useSessionQueue(sessionId: string, history?: SessionMessages) {
  const queue = useQueueMutations(history?.session)
  const { data: liveQueue } = useQuery({
    ...sessionQueueQuery(sessionId),
    enabled: Boolean(queue && threadCapabilities(history?.session.backend === 'cloud').queue_mutations),
  })
  if (!history || !queue) return
  const { append, mutate } = queue

  const { session } = history
  const snapshot = liveQueue ?? history
  const actions = snapshot.allowed_actions
  const prompts = normalizeQueuedMessagesForDisplay(
    snapshot.queue ? queuedMessages(snapshot.queue) : session.queued_messages ?? [],
  )
  const pendingSteers = snapshot.pending_steers
    ? queuedMessages(snapshot.pending_steers)
    : session.pending_steer_message ? [session.pending_steer_message] : []
  const list = prompts.length > 0 && actions?.includes('delete') && actions.includes('edit') && actions.includes('reorder')
    ? {
        prompts,
        onSteer: actions.includes('steer') ? (id: string) => mutate({ op: 'steer', id }) : undefined,
        onDelete: (id: string) => mutate({ op: 'delete', id }),
        onEdit: (id: string, text: string) => mutate({ op: 'edit', id, message: { text } }),
        onReorder: (ids: string[]) => mutate({ op: 'reorder', ids }),
      }
    : undefined
  return { append, pendingSteers, list }
}
