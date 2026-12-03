import { type RefObject, useLayoutEffect, useState } from 'react'
import { layoutViewport } from '@/lib/dom/zoom'

const MARGIN = 8

export type Side = 'above' | 'below'

// Where a panel of `height` anchored to `anchor` opens: on the preferred side
// while it fits there, otherwise on the roomier side, and never taller than
// that side's room or `cap`, so a long panel scrolls instead of leaving the window.
export function verticalPlacement(anchor: DOMRect, height: number, preferred: Side, gap: number, cap = Infinity) {
  const viewport = layoutViewport()
  const room = { above: anchor.top - gap - MARGIN, below: viewport.height - anchor.bottom - gap - MARGIN }
  const other = preferred === 'above' ? 'below' : 'above'
  const shown = Math.min(height, cap)
  const side: Side = shown <= room[preferred] || room[preferred] >= room[other] ? preferred : other
  const maxHeight = Math.min(room[side], cap)
  return {
    side,
    maxHeight,
    scrolls: height > maxHeight,
    top: side === 'below' ? anchor.bottom + gap : undefined,
    bottom: side === 'above' ? viewport.height - anchor.top + gap : undefined,
  }
}

// The placement of an open panel, from its full content height measured
// before it paints. Every render remeasures, since the content can change
// without its props.
export function usePlacement(panel: RefObject<HTMLElement | null>, anchor: DOMRect | null, preferred: Side, gap: number, cap?: number) {
  const [height, setHeight] = useState(0)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (panel.current) setHeight(panel.current.scrollHeight)
  })
  return anchor ? verticalPlacement(anchor, height, preferred, gap, cap) : undefined
}
