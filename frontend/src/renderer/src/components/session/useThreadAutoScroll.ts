import { type MouseEvent, type UIEvent, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { motionReduced } from '@/lib/motionReduced'
import { SEND_MOTION } from './sendArrival'

const NEAR_BOTTOM_PX = 80
// How long a send may take to show its message, such as a group's upload.
const SEND_WAIT_MS = 2000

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

// Where the rows stand in the viewport, leaving out the glide's own offset.
function restingTop(rows: Element): number {
  return rows.getBoundingClientRect().top - offset(rows)
}

function offset(rows: Element): number {
  return new DOMMatrixReadOnly(getComputedStyle(rows).transform).m42
}

// The rows above a send slide up from where they stood as its message makes
// room, instead of stepping a message tall. Until the message comes in, moves
// such as the composer clearing only reset where the rows stand; once it has,
// every move until the slide ends joins the slide.
function createSendGlide() {
  let rows: HTMLElement | undefined
  let top = 0
  let deadline = 0
  let sliding = false
  let slide: Animation | undefined
  return {
    arm(next: HTMLElement, layout: ResizeObserver) {
      rows = next
      top = restingTop(next)
      deadline = performance.now() + SEND_WAIT_MS
      sliding = false
      // A log anchored to its end moves its rows up without growing the thread.
      layout.observe(next)
    },
    // Runs after each layout of the thread, once the thread is pinned.
    follow(content: HTMLElement, layout: ResizeObserver) {
      if (!rows) return
      const now = performance.now()
      const resting = restingTop(rows)
      const moved = top - resting
      top = resting
      if (now >= deadline || !rows.isConnected) {
        layout.unobserve(rows)
        rows = undefined
        return
      }
      if (Math.abs(moved) < 0.5 || (!sliding && moved < 0)) return
      if (!sliding) deadline = now + SEND_MOTION.duration
      sliding = true
      const from = moved + offset(rows)
      slide?.cancel()
      // Nothing the slide pushes below the thread's end may lengthen its scroll.
      content.style.overflowY = 'clip'
      slide = rows.animate({ transform: [`translateY(${from}px)`, 'none'] }, { ...SEND_MOTION, duration: deadline - now })
      slide.onfinish = () => {
        content.style.overflowY = ''
      }
    },
  }
}

export function useThreadAutoScroll({ resetKey }: { resetKey: string }) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const [scrollState] = useState(createThreadScrollState)
  const [glide] = useState(createSendGlide)
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)

  const pinToBottom = useCallback(() => {
    scrollState.follow()
    setShowScrollToBottom(false)
    const el = scrollRef.current
    if (el) scrollState.resize(el)
  }, [scrollState])

  // Re-pin on any content-box change (sent bubble, streaming deltas, composer
  // collapse, image/markdown reflow). Proxying growth through render counters
  // missed shifts that landed after a send, so sends sometimes stopped short.
  const settle = useCallback(() => {
    const node = scrollRef.current
    const content = node?.firstElementChild
    const observer = observerRef.current
    if (!node || !(content instanceof HTMLElement) || !observer) return
    setShowScrollToBottom(scrollState.resize(node))
    glide.follow(content, observer)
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

  useLayoutEffect(() => {
    pinToBottom()
  }, [resetKey, pinToBottom])

  const pinForSend = useCallback(() => {
    pinToBottom()
    const rows = scrollRef.current?.firstElementChild?.firstElementChild
    const observer = observerRef.current
    if (!(rows instanceof HTMLElement) || !observer || motionReduced()) return
    glide.arm(rows, observer)
  }, [pinToBottom, glide])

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
    pinForSend,
    pauseFollowing: scrollState.pause,
  }
}
