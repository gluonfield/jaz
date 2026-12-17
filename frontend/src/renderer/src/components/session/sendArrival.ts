import { useLayoutEffect, useRef } from 'react'
import { motionReduced } from '@/lib/motionReduced'

export const SEND_MOTION = { duration: 320, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }

// A message the person sends grows in from the composer's corner while the
// thread glides up to make room for it (useThreadAutoScroll). With motion
// reduced it only fades in.
export function sendArrival(node: HTMLElement) {
  if (motionReduced()) {
    node.animate({ opacity: [0, 1] }, { duration: 150, easing: 'ease-out' })
    return
  }
  node.style.transformOrigin = '100% 100%'
  node.animate([{ opacity: 0, transform: 'scale(0.95)' }, { opacity: 1, offset: 0.6 }, { opacity: 1, transform: 'none' }], SEND_MOTION)
}

// Rows a log shows when it opens or pages in stay still. A message sent after
// that comes in once, by its request ID, however its row settles later.
export function useSendArrivals(sent: ReadonlySet<string>) {
  const shown = useRef<Set<string>>(null)
  useLayoutEffect(() => {
    shown.current = new Set(sent)
  })
  return (node: HTMLElement | null, id?: string) => {
    if (!node || !id || !sent.has(id) || !shown.current || shown.current.has(id)) return
    shown.current.add(id)
    sendArrival(node)
  }
}
