import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'
import { type DragEvent, useState } from 'react'
import { useToast } from '@/components/ui/toast'
import { moveSessionToSpace } from '@/lib/api/sessions'
import type { Session } from '@/lib/api/types'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import type { SessionProjectGroup } from './sidebarSessionModel'

export const THREAD_DRAG_TYPE = 'application/x-jaz-thread'

type ThreadDrag = { session: Session; from?: string }
type DropGroup = Pick<SessionProjectGroup, 'key' | 'kind'>
export type ThreadMove = { session: Session; spaceId: string }

// A window has one drag at a time; dragover can read only its types, so the
// dragged thread waits here until the drop.
let dragged: ThreadDrag | null = null

export function startThreadDrag(event: DragEvent, drag: ThreadDrag): void {
  event.dataTransfer.clearData()
  event.dataTransfer.setData(THREAD_DRAG_TYPE, drag.session.id)
  event.dataTransfer.effectAllowed = 'move'
  dragged = drag
}

export function endThreadDrag(): void {
  dragged = null
}

function accepts(group: DropGroup, event: DragEvent): ThreadDrag | null {
  if (!dragged || !event.dataTransfer.types.includes(THREAD_DRAG_TYPE)) return null
  if (group.key === dragged.from || group.key === dragged.session.space_id) return null
  return group.kind === (dragged.session.backend === 'cloud' ? 'cloud' : 'local') ? dragged : null
}

export function threadDropHandlers(group: DropGroup, setOver: (over: boolean) => void, move: (move: ThreadMove) => void) {
  return {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!accepts(group, event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setOver(true)
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
    },
    onDrop(event: DragEvent<HTMLElement>) {
      setOver(false)
      const drag = accepts(group, event)
      if (!drag) return
      event.preventDefault()
      move({ session: drag.session, spaceId: group.key })
    },
  }
}

export function moveThreadMutation(queryClient: QueryClient, onError: (message: string) => void) {
  const setSpace = (id: string, spaceId: string | undefined) =>
    queryClient.setQueryData<Session[]>(keys.sidebarSessions, (sessions) =>
      sessions?.map((session) => (session.id === id ? { ...session, space_id: spaceId } : session)))
  return {
    mutationFn: ({ session, spaceId }: ThreadMove) => moveSessionToSpace(session.id, spaceId),
    onMutate: async ({ session, spaceId }: ThreadMove) => {
      await queryClient.cancelQueries({ queryKey: keys.sidebarSessions })
      setSpace(session.id, spaceId || undefined)
    },
    onError: (error: Error, { session }: ThreadMove) => {
      setSpace(session.id, session.space_id)
      onError(error.message || 'Could not move chat')
    },
    onSettled: (_data: unknown, _error: Error | null, { session }: ThreadMove) =>
      invalidateSessionLists(queryClient, { session: session.id }),
  }
}

export function useMoveThread(): (move: ThreadMove) => void {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation(moveThreadMutation(queryClient, (message) => toast(message, 'danger'))).mutate
}

export function useThreadDropTarget(group: DropGroup) {
  const move = useMoveThread()
  const [over, setOver] = useState(false)
  useWindowEvent('dragend', () => setOver(false), over)
  return { over, dropProps: threadDropHandlers(group, setOver, move) }
}
