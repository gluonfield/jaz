import { type RefObject, useLayoutEffect, useState } from 'react'
import { layoutViewport } from '@/lib/dom/zoom'

const MARGIN = 8

export type Side = 'above' | 'below'

// Where a panel anchored to `anchor` opens: on the preferred side while it
// fits there, otherwise on the roomier side, and never taller than its side's
// room, so a long panel scrolls instead of leaving the window.
export function verticalPlacement(anchor: DOMRect, height: number, preferred: Side, gap: number) {
  const viewport = layoutViewport()
  const room = { above: anchor.top - gap - MARGIN, below: viewport.height - anchor.bottom - gap - MARGIN }
  const other = preferred === 'above' ? 'below' : 'above'
  const side: Side = height <= room[preferred] || room[preferred] >= room[other] ? preferred : other
  return {
    side,
    maxHeight: room[side],
    top: side === 'below' ? anchor.bottom + gap : undefined,
    bottom: side === 'above' ? viewport.height - anchor.top + gap : undefined,
  }
}

// The full height of an open panel's content, measured before it paints.
// Every render remeasures, since the content can change without its props.
export function usePanelHeight(panel: RefObject<HTMLElement | null>, open: boolean): number {
  const [height, setHeight] = useState(0)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (open && panel.current) setHeight(panel.current.scrollHeight)
  })
  return height
}
