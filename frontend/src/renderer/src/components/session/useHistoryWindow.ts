import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { HistoryPaging } from '@/lib/hooks/useSessionHistory'
import { isNearBottom, type ScrollViewport } from './useThreadAutoScroll'

const TOP_LOAD_THRESHOLD_PX = 240

type AnchorViewport = Pick<HTMLElement, 'getBoundingClientRect' | 'scrollTop'>

export type ReadingAnchor = {
  element: Element
  isFirst: boolean
  top: number
  bottom: number
}

function measureAnchor(viewport: AnchorViewport, element: Element, isFirst: boolean): ReadingAnchor {
  const origin = viewport.getBoundingClientRect().top - viewport.scrollTop
  const rect = element.getBoundingClientRect()
  return {
    element,
    isFirst,
    top: rect.top - origin,
    bottom: rect.bottom - origin,
  }
}

export function shouldTriggerHistoryLoad(viewport: ScrollViewport): boolean {
  return viewport.clientHeight > 0 && viewport.scrollTop <= TOP_LOAD_THRESHOLD_PX &&
    (viewport.scrollTop <= 1 || !isNearBottom(viewport))
}

export function captureReadingAnchor(
  viewport: AnchorViewport,
  history: Pick<HTMLElement, 'children'>,
): ReadingAnchor | null {
  const viewportTop = viewport.getBoundingClientRect().top
  const { children } = history
  if (!children.length) return null
  let first = 0
  let last = children.length - 1
  while (first < last) {
    const middle = Math.floor((first + last) / 2)
    if (children[middle].getBoundingClientRect().bottom > viewportTop + 1) last = middle
    else first = middle + 1
  }
  return measureAnchor(viewport, children[first], first === 0)
}

export function computeAnchorDrift(
  viewport: AnchorViewport,
  anchor: ReadingAnchor,
  mode: 'prepend' | 'resize',
): number {
  if (!anchor.element.isConnected) return 0
  const next = measureAnchor(viewport, anchor.element, anchor.isFirst)
  return mode === 'prepend' && anchor.isFirst ? next.bottom - anchor.bottom : next.top - anchor.top
}

function restoreReadingAnchor(viewport: HTMLDivElement, anchor: ReadingAnchor, mode: 'prepend' | 'resize') {
  const drift = computeAnchorDrift(viewport, anchor, mode)
  if (Math.abs(drift) > 0.5) viewport.scrollTop += drift
}

// Renders the newest `initial` of `count` items and reveals `batch` more as the
// reader scrolls up, fetching earlier pages once every loaded item is shown.
export function useHistoryWindow({
  scrollRef,
  count,
  initial,
  batch,
  keyAt,
  paging,
  showAll = false,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  count: number
  initial: number
  batch: number
  keyAt: (index: number) => string | undefined
  paging?: HistoryPaging
  showAll?: boolean
}) {
  // A revised snapshot can prepend a whole page while appending a single
  // reply. Keep the same first row until the reader asks for older history.
  const windowAt = (start: number) => ({ start, key: keyAt(start) })
  const latest = Math.max(0, count - initial)
  const [range, setRange] = useState(() => windowAt(latest))
  if (range.key !== keyAt(range.start)) {
    let index = count - 1
    while (index >= 0 && range.key !== keyAt(index)) index--
    setRange(windowAt(index < 0 ? latest : index))
  }

  const start = showAll ? 0 : range.start
  const firstKey = keyAt(start)
  const cursor = paging?.cursor
  const hasMore = start > 0 || Boolean(paging?.hasEarlier)
  const historyRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<ReadingAnchor | null>(null)
  const revealEarlier = useEffectEvent(() => {
    if (start > 0) setRange(windowAt(Math.max(0, start - batch)))
    else void paging?.loadEarlier()
  })

  useLayoutEffect(() => {
    const viewport = scrollRef.current
    const history = historyRef.current
    if (!viewport || !history) return
    const first = history.firstElementChild
    if (!first) return
    const previous = anchor.current
    // Prepending a page can add a timestamp to the retained first row
    // before the newly loaded rows become visible.
    if (previous) restoreReadingAnchor(viewport, previous, 'prepend')
    anchor.current = isNearBottom(viewport) ? null : captureReadingAnchor(viewport, history)
  }, [firstKey, start, scrollRef])

  useEffect(() => {
    const viewport = scrollRef.current
    const history = historyRef.current
    if (!viewport || !history) return

    let atTop = false
    const update = () => {
      const current = anchor.current
      const pinned = isNearBottom(viewport)
      if (current && !pinned) restoreReadingAnchor(viewport, current, 'resize')
      const wasAtTop = atTop
      atTop = hasMore && shouldTriggerHistoryLoad(viewport)
      anchor.current = atTop || !pinned ? captureReadingAnchor(viewport, history) : null
      if (atTop && !wasAtTop) revealEarlier()
    }

    const observer = new ResizeObserver(update)
    viewport.addEventListener('scroll', update, { passive: true })
    observer.observe(history)
    observer.observe(viewport)
    return () => {
      viewport.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [start, firstKey, hasMore, cursor, scrollRef])

  return { start, historyRef }
}
