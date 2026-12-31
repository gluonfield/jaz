import { type MouseEvent, type UIEvent, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { MESSAGE_MOTION } from '@/components/session/messageArrival'

const NEAR_BOTTOM_PX = 80

export type ScrollViewport = Pick<HTMLDivElement, 'clientHeight' | 'scrollHeight' | 'scrollTop'>

export function isNearBottom(el: ScrollViewport): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
}

function clampedScrollTop(el: ScrollViewport, top = el.scrollTop): number {
  return Math.min(top, Math.max(0, el.scrollHeight - el.clientHeight))
}

export function createThreadScrollState() {
  let following = true
  let scrollHeight: number | undefined
  let lastScrollTop: number | undefined
  return {
    follow() {
      following = true
    },
    pause() {
      following = false
    },
    scroll(el: ScrollViewport) {
      const currentTop = clampedScrollTop(el)
      const movedUp = lastScrollTop !== undefined && currentTop < clampedScrollTop(el, lastScrollTop) - 1
      const resized = scrollHeight !== undefined && el.scrollHeight !== scrollHeight
      scrollHeight = el.scrollHeight
      if (movedUp) {
        following = false
      } else if (following && resized) {
        el.scrollTop = el.scrollHeight
      } else {
        following = isNearBottom(el)
      }
      lastScrollTop = clampedScrollTop(el)
      return !following
    },
    resize(el: ScrollViewport) {
      scrollHeight = el.scrollHeight
      if (following) el.scrollTop = el.scrollHeight
      lastScrollTop = clampedScrollTop(el)
      return !following
    },
  }
}

// Follow an existing row just above the status line. Its pinned position
// discounts a history prepend or a widget resize even in the first frame
// of an arrival, and still moves in a short, bottom-aligned chat.
function createArrivalGlide() {
  let rows: HTMLElement | undefined
  let anchor: HTMLElement | null = null
  let top = 0
  let arrival: { node: HTMLElement; end: number } | undefined
  let slide: Animation | undefined
  return {
    arrive(node: HTMLElement) {
      arrival = { node, end: performance.now() + MESSAGE_MOTION.duration }
    },
    follow(viewport: HTMLElement, layout: ResizeObserver, paused: boolean) {
      const content = viewport.firstElementChild
      const next = content?.firstElementChild
      if (!(content instanceof HTMLElement) || !(next instanceof HTMLElement)) return
      if (next !== rows) {
        if (rows) layout.unobserve(rows)
        rows = next
        layout.observe(rows)
        arrival = undefined
      }
      const resting = rows.offsetTop - (viewport.scrollHeight - viewport.clientHeight)
      const moved = anchor && !anchor.isConnected ? 0 : top - resting - (anchor?.offsetTop ?? 0)
      const last = rows.lastElementChild
      const row = last?.hasAttribute('data-thread-status') ? last.previousElementSibling : last
      anchor = row instanceof HTMLElement ? row : null
      top = resting + (anchor?.offsetTop ?? 0)
      if (!arrival) return
      const duration = arrival.end - performance.now()
      if (paused || duration <= 0 || !arrival.node.isConnected || (!slide && moved <= 0)) {
        arrival = undefined
        return
      }
      if (!moved) return
      const offset = slide ? new DOMMatrixReadOnly(getComputedStyle(rows).transform).m42 : 0
      slide?.cancel()
      // Nothing the slide pushes below the thread's end may lengthen its scroll.
      content.style.overflowY = 'clip'
      slide = rows.animate({ transform: [`translateY(${moved + offset}px)`, 'none'] }, { ...MESSAGE_MOTION, duration })
      const current = arrival
      slide.onfinish = () => {
        if (arrival === current) arrival = undefined
        content.style.overflowY = ''
        slide = undefined
      }
    },
  }
}

export function useThreadAutoScroll({ resetKey }: { resetKey: string }) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const [scrollState] = useState(createThreadScrollState)
  const [glide] = useState(createArrivalGlide)
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)

  // Re-pin on any content-box change (sent bubble, streaming deltas, composer
  // collapse, image/markdown reflow). Proxying growth through render counters
  // missed shifts that landed after a send, so sends sometimes stopped short.
  const settle = useCallback(() => {
    const node = scrollRef.current
    const observer = observerRef.current
    if (!node || !observer) return
    const paused = scrollState.resize(node)
    setShowScrollToBottom(paused)
    glide.follow(node, observer, paused)
  }, [scrollState, glide])

  const attachScroll = useCallback((node: HTMLDivElement | null) => {
    observerRef.current?.disconnect()
    scrollRef.current = node
    if (!node?.firstElementChild) return
    const observer = new ResizeObserver(settle)
    observer.observe(node)
    observer.observe(node.firstElementChild, { box: 'border-box' })
    observerRef.current = observer
  }, [settle])

  // The thread ends above the composer, and moves with it in the same frame.
  const setDockHeight = useCallback((height: number) => {
    scrollRef.current?.style.setProperty('--dock-height', `${height}px`)
    settle()
  }, [settle])

  const pinToBottom = useCallback(() => {
    scrollState.follow()
    settle()
  }, [scrollState, settle])

  useLayoutEffect(() => {
    pinToBottom()
  }, [resetKey, pinToBottom])

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setShowScrollToBottom(scrollState.scroll(event.currentTarget))
  }, [scrollState])

  const onClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target
    if (!(target instanceof Element) || !target.closest('button[aria-expanded="false"]:not([aria-haspopup])')) return
    // A disclosure is a reading interaction: let it grow below its trigger
    // instead of treating its transition as new transcript output.
    scrollState.pause()
    setShowScrollToBottom(true)
  }, [scrollState])

  return {
    scrollRef,
    attachScroll,
    settle,
    setDockHeight,
    showScrollToBottom,
    onScroll,
    onClickCapture,
    scrollToBottom: pinToBottom,
    onArrival: glide.arrive,
    pauseFollowing: scrollState.pause,
  }
}
