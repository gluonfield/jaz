import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { HistoryPaging } from '@/lib/hooks/useSessionHistory'
import { isNearBottom, type ScrollViewport } from './useThreadAutoScroll'

const TOP_LOAD_THRESHOLD_PX = 240

type MeasuredViewport = ScrollViewport & Pick<HTMLElement, 'getBoundingClientRect'>

export type ReadingAnchor = {
  element: Element
  isFirst: boolean
  viewportTop: number
  viewportBottom: number
}

function measureAnchor(viewportTop: number, element: Element, isFirst: boolean): ReadingAnchor {
  const rect = element.getBoundingClientRect()
  return {
    element,
    isFirst,
    viewportTop: rect.top - viewportTop,
    viewportBottom: rect.bottom - viewportTop,
  }
}

export function shouldTriggerHistoryLoad(viewport: ScrollViewport): boolean {
  const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
  if (maxScroll > 40 && isNearBottom(viewport)) return false
  return viewport.scrollTop <= TOP_LOAD_THRESHOLD_PX
}

export function captureReadingAnchor(
  viewport: MeasuredViewport,
  history: Pick<HTMLElement, 'children'>,
  sentinel?: Element | null,
): ReadingAnchor | null {
  const viewportTop = viewport.getBoundingClientRect().top
  let firstItem: Element | null = null
  let fallback: Element | null = null
  for (let i = 0; i < history.children.length; i += 1) {
    const child = history.children[i]
    if (child === sentinel) continue
    firstItem ??= child
    fallback = child
    if (child.getBoundingClientRect().bottom > viewportTop + 1) {
      return measureAnchor(viewportTop, child, child === firstItem)
    }
  }
  return fallback ? measureAnchor(viewportTop, fallback, fallback === firstItem) : null
}

export function computeAnchorDrift(
  viewport: Pick<HTMLElement, 'getBoundingClientRect'>,
  anchor: ReadingAnchor,
  mode: 'prepend' | 'resize',
): number {
  if (!anchor.element.isConnected) return 0
  const viewportTop = viewport.getBoundingClientRect().top
  const rect = anchor.element.getBoundingClientRect()
  if (mode === 'prepend' && anchor.isFirst) {
    return rect.bottom - viewportTop - anchor.viewportBottom
  }
  return rect.top - viewportTop - anchor.viewportTop
}

function useHistoryScroll({
  scrollRef,
  firstKey,
  hasMore,
  cursor,
  onLoadMore,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  firstKey: string | undefined
  hasMore: boolean
  cursor?: number
  onLoadMore: () => void
}) {
  const historyRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<ReadingAnchor | null>(null)
  const pendingScrollTop = useRef<number | null>(null)
  const loadMore = useRef(onLoadMore)

  useLayoutEffect(() => {
    loadMore.current = onLoadMore
  })

  const applyScrollTop = (viewport: HTMLDivElement, nextScrollTop: number) => {
    viewport.scrollTop = Math.max(0, nextScrollTop)
    pendingScrollTop.current = viewport.scrollTop
  }

  useLayoutEffect(() => {
    const viewport = scrollRef.current
    const history = historyRef.current
    if (!viewport || !history) return
    const first = history.firstElementChild === sentinelRef.current
      ? history.children[1] ?? null
      : history.firstElementChild
    if (!first) return
    const previous = anchor.current
    if (previous && previous.element !== first && previous.element.isConnected) {
      const drift = computeAnchorDrift(viewport, previous, 'prepend')
      if (Math.abs(drift) > 0.5) {
        applyScrollTop(viewport, viewport.scrollTop + drift)
      }
    }
    anchor.current = isNearBottom(viewport) ? null : captureReadingAnchor(viewport, history, sentinelRef.current)
  }, [firstKey, scrollRef])

  useEffect(() => {
    const viewport = scrollRef.current
    const history = historyRef.current
    if (!viewport || !history) return

    const onScroll = () => {
      if (pendingScrollTop.current !== null && Math.abs(viewport.scrollTop - pendingScrollTop.current) <= 1) {
        pendingScrollTop.current = null
        return
      }
      pendingScrollTop.current = null
      anchor.current = isNearBottom(viewport)
        ? null
        : captureReadingAnchor(viewport, history, sentinelRef.current)
    }

    const observer = new ResizeObserver(() => {
      const current = anchor.current
      if (!current) return
      if (isNearBottom(viewport) || !current.element.isConnected) {
        anchor.current = null
        return
      }
      const drift = computeAnchorDrift(viewport, current, 'resize')
      if (Math.abs(drift) > 0.5) {
        applyScrollTop(viewport, viewport.scrollTop + drift)
      }
      anchor.current = measureAnchor(viewport.getBoundingClientRect().top, current.element, current.isFirst)
    })

    viewport.addEventListener('scroll', onScroll, { passive: true })
    observer.observe(history)
    return () => {
      viewport.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
  }, [scrollRef])

  useEffect(() => {
    const viewport = scrollRef.current
    const sentinel = sentinelRef.current
    if (!viewport || !sentinel || !hasMore) return
    let observer: IntersectionObserver | null = null
    // Arm on the next frame so the observer sees the post-prepend restored
    // scrollTop instead of firing a synchronous cascade from the old offset.
    const frame = requestAnimationFrame(() => {
      observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting || !shouldTriggerHistoryLoad(viewport)) return
        const history = historyRef.current
        if (history) {
          anchor.current = captureReadingAnchor(viewport, history, sentinel)
        }
        loadMore.current()
      }, { root: viewport, rootMargin: `${TOP_LOAD_THRESHOLD_PX}px 0px 0px` })
      observer.observe(sentinel)
    })
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [firstKey, hasMore, cursor, scrollRef])

  return { historyRef, sentinelRef }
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
  const reveal = () => {
    if (start > 0) {
      setRange((current) => ({ count, visible: Math.min(count, current.visible + batch) }))
      return
    }
    if (!paging || paging.loading) return
    void paging.loadEarlier()
  }
  const scroll = useHistoryScroll({
    scrollRef,
    firstKey: keyAt(start),
    hasMore: start > 0 || Boolean(paging?.hasEarlier),
    cursor: paging?.cursor,
    onLoadMore: reveal,
  })
  return { start, ...scroll }
}
