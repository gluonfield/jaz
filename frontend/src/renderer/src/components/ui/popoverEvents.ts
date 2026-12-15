import { type RefObject, useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { layoutRect } from '@/lib/dom/zoom'

type Anchoring = {
  anchor: RefObject<Element | null>
  menu: RefObject<Element | null>
  onClose: () => void
}

function sameRect(a: DOMRect | null, b: DOMRect): boolean {
  return a?.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height
}

// A menu anchored to a trigger closes on an outside press or Escape only. Scrolls
// and resizes move it with its trigger, so content moving by itself, such as a
// streaming reply, never closes it.
export function bindPopoverEvents({ anchor, menu, onClose, onAnchorMove }: Anchoring & { onAnchorMove: () => void }): () => void {
  let frame = 0
  const scheduleAnchorMove = () => {
    window.cancelAnimationFrame(frame)
    frame = window.requestAnimationFrame(onAnchorMove)
  }
  const onDown = (event: MouseEvent) => {
    const target = event.target
    if (target instanceof Node && (anchor.current?.contains(target) || menu.current?.contains(target))) return
    onClose()
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    onClose()
  }
  const onScroll = (event: Event) => {
    if (event.target instanceof Node && event.target.contains(anchor.current)) scheduleAnchorMove()
  }
  document.addEventListener('mousedown', onDown)
  document.addEventListener('keydown', onKey)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', scheduleAnchorMove)
  return () => {
    window.cancelAnimationFrame(frame)
    document.removeEventListener('mousedown', onDown)
    document.removeEventListener('keydown', onKey)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', scheduleAnchorMove)
  }
}

// The trigger's rect while its menu is open, kept current as renders, scrolls
// and resizes move the trigger.
export function useAnchorRect(open: boolean, { anchor, menu, onClose }: Anchoring): DOMRect | null {
  const [rect, setRect] = useState<DOMRect | null>(null)
  const measure = useCallback(() => {
    const next = anchor.current && layoutRect(anchor.current)
    setRect((current) => (!next || sameRect(current, next) ? current : next))
  }, [anchor])

  useLayoutEffect(() => {
    if (open) measure()
  })

  useEffect(() => {
    if (!open) return
    return bindPopoverEvents({ anchor, menu, onClose, onAnchorMove: measure })
  }, [anchor, menu, measure, onClose, open])

  return rect
}
