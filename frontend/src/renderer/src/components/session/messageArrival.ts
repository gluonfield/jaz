import { useCallback, useLayoutEffect, useRef } from 'react'
import type { SessionMessages } from '@/lib/api/types'
import { motionReduced } from '@/lib/motionReduced'
import type { TranscriptMessage } from '@/lib/outbox'

export const MESSAGE_MOTION = { duration: 320, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
export const ARRIVE = 'message-arrive 0.35s cubic-bezier(0.2,0,0,1) backwards'

export function messageArrival(node: HTMLElement, direction: 'sent' | 'received', onArrival?: (node: HTMLElement) => void) {
  if (motionReduced()) {
    if (direction === 'sent') node.animate({ opacity: [0, 1] }, { duration: 150, easing: 'ease-out' })
    return
  }
  onArrival?.(node)
  if (direction === 'received') {
    node.style.animation = ARRIVE
    return
  }
  node.style.transformOrigin = '100% 100%'
  node.animate([{ opacity: 0, transform: 'scale(0.95)' }, { opacity: 1, offset: 0.6 }, { opacity: 1, transform: 'none' }], MESSAGE_MOTION)
}

// The cursor advances on live delivery, not on paging. Message numbers are
// independent of that cursor and the outbox assigns temporary ones.
export function useMessageArrivals(
  history: SessionMessages | undefined,
  messages: TranscriptMessage[],
  live: boolean,
  onArrival: (node: HTMLElement) => void,
) {
  const previous = useRef<{ history: SessionMessages; messages: TranscriptMessage[] }>(null)
  const revision = history?.history_revision
  const cursor = history?.replay_cursor ?? 0
  useLayoutEffect(() => {
    previous.current = history ? { history, messages } : null
  }, [history, messages])
  return useCallback((node: HTMLElement | null, message: TranscriptMessage) => {
    const last = previous.current
    if (!node || !last) return
    if (!message.outbox) {
      if (!live || message.delivery || last.history.history_revision !== revision) return
      if (cursor <= last.history.replay_cursor || message.seq <= (last.history.messages.at(-1)?.seq ?? 0)) return
    }
    const id = message.outbox?.id ?? message.client_message_id
    if (id && last.messages.some((row) => row.outbox?.id === id || row.delivery?.id === id)) return
    messageArrival(node, message.outbox ? 'sent' : 'received', onArrival)
  }, [live, cursor, revision, onArrival])
}
