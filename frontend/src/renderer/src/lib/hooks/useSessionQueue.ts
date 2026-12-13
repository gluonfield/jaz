import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/ui/toast'
import { threadCapabilities } from '@/lib/api/canonicalThreads'
import { mutateSessionQueue, queuedMessages, sessionQueueQuery, type QueueMutation } from '@/lib/api/sessions'
import type { ChatMessage, QueuedAction, QueuedMessage, Session, SessionMessages } from '@/lib/api/types'
import { isRecordedSend } from '@/lib/outbox'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import { normalizeQueuedMessagesForDisplay, queuedActionMessage } from '@/lib/sessionQueue'
import { appendSessionPrompt } from '@/lib/sessionPrompt'
import type { SendMessageHandler, SendMessageOptions } from '@/lib/sendMessage'

type QueueChange = QueueMutation | { op: 'prompt'; text: string; options: SendMessageOptions }

export interface QueueAppender {
  prompt: SendMessageHandler
  actionHandler: (action: QueuedAction, label: string) => () => void
}

export function useQueueMutations(session?: Session) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const { mutate, mutateAsync } = useMutation({
    mutationKey: session ? keys.sessionQueue(session.id) : [],
    scope: session && { id: `queue:${session.id}` },
    mutationFn: session && (async (mutation: QueueChange) => {
      if (mutation.op !== 'prompt') return mutateSessionQueue(session.id, mutation)
      await appendSessionPrompt(session.id, mutation.text, mutation.options, {
        cloudRunId: session.backend === 'cloud' ? session.run_id || session.id : undefined,
        mode: 'queue',
      })
    }),
    onError(error, mutation) {
      const reason = mutation.op === 'steer' ? "Couldn't steer prompt" : 'Queue update failed'
      toast(`${reason}: ${error.message}`, 'danger')
    },
    onSettled(updated, error) {
      if (!session) return
      if (updated) queryClient.setQueryData(keys.sessionQueue(session.id), updated)
      else void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(session.id) })
      if (!error) invalidateSessionLists(queryClient, { session: session.id })
      void queryClient.invalidateQueries({ queryKey: keys.sessionMessages(session.id) })
    },
  })
  if (!session || session.source_type === 'bot') return

  const append: QueueAppender = {
    async prompt(text, options = {}) {
      await mutateAsync({ op: 'prompt', text, options })
    },
    actionHandler: (action, label) => () => {
      mutate({ op: 'append', message: queuedActionMessage(action, label) })
    },
  }
  return { append, mutate }
}

export function useSessionQueue(sessionId: string, history: SessionMessages | undefined, transcript: ChatMessage[]) {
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
  const outsideTranscript = ({ client_request_id: id }: QueuedMessage) =>
    !id || !transcript.some((message) => isRecordedSend(message, id))
  const waiting = snapshot.queue ? queuedMessages(snapshot.queue) : session.queued_messages ?? []
  const prompts = normalizeQueuedMessagesForDisplay(waiting.filter(outsideTranscript))
  const steering = snapshot.pending_steers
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
  return { append, pendingSteers: steering.filter(outsideTranscript), list }
}
