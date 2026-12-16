import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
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
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]
    if (i === children.length - 1 || child.getBoundingClientRect().bottom > viewportTop + 1) {
      return measureAnchor(viewport, child, i === 0)
    }
  }
  return null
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
  const [range, setRange] = useState({ count, visible: initial })
  if (range.count !== count) {
    setRange({
      count,
      visible: Math.min(count, Math.max(initial, range.visible + (range.count ? count - range.count : 0))),
    })
  }

  const start = showAll ? 0 : Math.max(0, count - range.visible)
  const firstKey = keyAt(start)
  const cursor = paging?.cursor
  const hasMore = start > 0 || Boolean(paging?.hasEarlier)
  const historyRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<ReadingAnchor | null>(null)
  const page = useRef(paging)

  useLayoutEffect(() => {
    page.current = paging
  }, [paging])

  useLayoutEffect(() => {
    const viewport = scrollRef.current
    const history = historyRef.current
    if (!viewport || !history) return
    const first = history.firstElementChild
    if (!first) return
    const previous = anchor.current
    if (previous && previous.element !== first) restoreReadingAnchor(viewport, previous, 'prepend')
    anchor.current = isNearBottom(viewport) ? null : captureReadingAnchor(viewport, history)
  }, [firstKey, scrollRef])

  useEffect(() => {
    const viewport = scrollRef.current
    const history = historyRef.current
    if (!viewport || !history) return

    let height = 0
    const update = (scroll: boolean) => {
      const current = anchor.current
      const pinned = isNearBottom(viewport)
      if (current && !pinned) restoreReadingAnchor(viewport, current, 'resize')
      const check = scroll || height !== viewport.clientHeight
      height = viewport.clientHeight
      const load = check && hasMore && shouldTriggerHistoryLoad(viewport)
      anchor.current = load || !pinned ? captureReadingAnchor(viewport, history) : null
      if (!load) return
      if (start > 0) {
        setRange(({ count, visible }) => ({ count, visible: Math.min(count, visible + batch) }))
      } else if (page.current?.hasEarlier && !page.current.loading) {
        void page.current.loadEarlier()
      }
    }

    const onScroll = () => update(true)
    const observer = new ResizeObserver(() => update(false))
    viewport.addEventListener('scroll', onScroll, { passive: true })
    observer.observe(history)
    observer.observe(viewport)
    return () => {
      viewport.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
  }, [start, batch, firstKey, hasMore, cursor, scrollRef])

  return { start, historyRef }
}
