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

export function useThreadAutoScroll({ resetKey }: { resetKey: string }) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const glideRef = useRef<{ rows: HTMLElement; top: number; until: number; end?: number; animation?: Animation } | null>(null)
  const scrollStateRef = useRef<ReturnType<typeof createThreadScrollState> | null>(null)
  if (!scrollStateRef.current) scrollStateRef.current = createThreadScrollState()
  const scrollState = scrollStateRef.current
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
  const attachScroll = useCallback((node: HTMLDivElement | null) => {
    observerRef.current?.disconnect()
    scrollRef.current = node
    const content = node?.firstElementChild
    if (!node || !(content instanceof HTMLElement)) return
    const observer = new ResizeObserver(() => {
      setShowScrollToBottom(scrollState.resize(node))
      // While a send's message comes in, the rows slide up from where they
      // stood instead of stepping a message tall; moves meanwhile join the slide.
      const glide = glideRef.current
      if (!glide) return
      const { rows } = glide
      const now = performance.now()
      const top = restingTop(rows)
      const moved = glide.top - top
      glide.top = top
      if (now >= (glide.end ?? glide.until) || !rows.isConnected) {
        glideRef.current = null
        observer.unobserve(rows)
        return
      }
      if (Math.abs(moved) < 0.5 || (glide.end === undefined && moved < 0)) return
      const from = moved + offset(rows)
      glide.end ??= now + SEND_MOTION.duration
      glide.animation?.cancel()
      // Nothing the slide pushes below the thread's end may lengthen its scroll.
      content.style.overflowY = 'clip'
      const animation = rows.animate({ transform: [`translateY(${from}px)`, 'none'] }, { ...SEND_MOTION, duration: glide.end - now })
      glide.animation = animation
      animation.onfinish = () => {
        content.style.overflowY = ''
      }
    })
    observer.observe(node)
    observer.observe(content, { box: 'border-box' })
    observerRef.current = observer
  }, [scrollState])

  useLayoutEffect(() => {
    pinToBottom()
  }, [resetKey, pinToBottom])

  const pinForSend = useCallback(() => {
    pinToBottom()
    const rows = scrollRef.current?.firstElementChild?.firstElementChild
    if (!(rows instanceof HTMLElement) || motionReduced()) return
    // A slide still running from the last send carries on into this one.
    const animation = glideRef.current?.rows === rows ? glideRef.current.animation : undefined
    glideRef.current = { rows, top: restingTop(rows), until: performance.now() + SEND_WAIT_MS, animation }
    // A log anchored to its end moves its rows up without growing the thread.
    observerRef.current?.observe(rows)
  }, [pinToBottom])

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setShowScrollToBottom(scrollState.scroll(event.currentTarget))
  }, [scrollState])

  const onClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target
    if (!(target instanceof Element) || !target.closest('button[aria-expanded="false"]')) return
    // A disclosure is a reading interaction: let it grow below its trigger
    // instead of treating its transition as new transcript output.
    scrollState.pause()
    setShowScrollToBottom(true)
  }, [scrollState])

  return {
    scrollRef,
    attachScroll,
    showScrollToBottom,
    onScroll,
    onClickCapture,
    scrollToBottom: pinToBottom,
    pinToBottom,
    pinForSend,
    pauseFollowing: scrollState.pause,
  }
}
