import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LiveThreadContext } from '@/lib/liveThread'
import { motionReduced } from '@/lib/motionReduced'
import { streamingMarkdown } from '@/lib/streamingMarkdown'

const STEP_MS = 40
const CATCH_UP_MS = 350
const MIN_CHARS_PER_MS = 0.12
const LONGEST_WORD = 24
const IDLE_MS = 1500
const FADE: KeyframeAnimationOptions = { duration: 480, easing: 'cubic-bezier(.33, 1, .68, 1)', fill: 'backwards' }

// How much of a reply is shown one step on. Text that has arrived but is not
// yet shown drains over about CATCH_UP_MS, so a burst lands at an even pace and
// a trickle is shown as it comes. A step ends on a whole word.
export function revealedLength(source: string, shown: number): number {
  const rate = Math.max(MIN_CHARS_PER_MS, (source.length - shown) / CATCH_UP_MS)
  const next = Math.min(source.length, shown + Math.ceil(rate * STEP_MS))
  const rest = source.slice(next, next + LONGEST_WORD)
  const space = rest.search(/\s/)
  if (space >= 0) return next + space
  return rest.length < LONGEST_WORD ? source.length : next
}

// Fades in every marked piece that starts at or after `settled`, spread across
// one step so the step reads as a single sweep. Pieces before `settled` have
// been seen, so they stay as they are however they were redrawn.
export function fadeInFrom(root: ParentNode, settled: number): void {
  if (motionReduced()) return
  const fresh = [...root.querySelectorAll<HTMLElement>('[data-reveal]')]
    .filter((piece) => Number(piece.dataset.reveal) >= settled)
  fresh.forEach((piece, index) => {
    piece.animate({ opacity: [0, 1] }, { ...FADE, delay: (STEP_MS * index) / fresh.length })
  })
}

// Markdown that grows by appending is streaming: it is shown at a steady pace
// however unevenly it arrives, each new word fades in, and its unfinished end
// is held back or closed. Text that is there at mount, replaced, or caught up on
// is drawn at once, as is everything when motion is reduced. Streaming ends once all of it
// is shown and nothing has arrived for IDLE_MS.
export function useStreamReveal(source: string) {
  const live = useContext(LiveThreadContext)
  const [reply, setReply] = useState({ source, shown: source.length, streaming: false })
  if (reply.source !== source) {
    const streaming = live && source.startsWith(reply.source)
    setReply({ source, shown: streaming && !motionReduced() ? reply.shown : source.length, streaming })
  }
  const { shown, streaming } = reply
  const markdown = useMemo(
    () => (streaming ? streamingMarkdown(source.slice(0, shown)) : { text: source, settled: source.length }),
    [source, shown, streaming],
  )
  const root = useRef<HTMLDivElement>(null)
  const settled = useRef(markdown.settled)
  useLayoutEffect(() => {
    if (streaming && root.current) fadeInFrom(root.current, settled.current)
    settled.current = markdown.settled
  }, [markdown, streaming])
  const waiting = shown < source.length
  useEffect(() => {
    if (!streaming) return
    const timer = setTimeout(() => setReply((current) => (
      current.shown < current.source.length
        ? { ...current, shown: revealedLength(current.source, current.shown) }
        : { ...current, streaming: false }
    )), waiting ? STEP_MS : IDLE_MS)
    return () => clearTimeout(timer)
  }, [streaming, shown, waiting])
  // A reply that is only an opening marker so far was drawn with it at mount:
  // holding it back now would take away its line until the text arrives.
  return { root, text: markdown.text || source.slice(0, shown), streaming }
}
