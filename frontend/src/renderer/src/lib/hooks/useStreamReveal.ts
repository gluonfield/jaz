import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { streamingMarkdown } from '@/lib/streamingMarkdown'

const FADE_MS = 700
const STAGGER_MS = 24
const MAX_DELAY_MS = 800
const FADE: KeyframeAnimationOptions = { duration: FADE_MS, easing: 'cubic-bezier(.37, .55, .86, .88)', fill: 'backwards' }

// Fades in every marked piece that starts at or after `settled`, each a beat
// after the one before, and returns when the last of them starts. Pieces before
// `settled` have been seen, so they stay as they are however they were redrawn.
export function fadeInFrom(root: ParentNode, settled: number, now: number, lastStart: number): number {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.classList.contains('jaz-no-effects')) return lastStart
  let start = lastStart
  for (const piece of root.querySelectorAll<HTMLElement>('[data-reveal]')) {
    if (Number(piece.dataset.reveal) < settled) continue
    start = Math.min(Math.max(now, start + STAGGER_MS), now + MAX_DELAY_MS)
    piece.animate({ opacity: [0, 1] }, { ...FADE, delay: start - now })
  }
  return start
}

// Markdown that grows by appending is streaming: what it adds fades in word by
// word, and its unfinished end is held back or closed. Text that is there at
// mount, or replaced, is drawn at once. Streaming ends once nothing has arrived
// for as long as the last fade takes.
export function useStreamReveal(source: string) {
  const [seen, setSeen] = useState({ source, streaming: false })
  if (seen.source !== source) setSeen({ source, streaming: source.startsWith(seen.source) })
  const streaming = seen.streaming
  const shown = useMemo(
    () => (streaming ? streamingMarkdown(source) : { text: source, settled: source.length }),
    [source, streaming],
  )
  const root = useRef<HTMLDivElement>(null)
  const settled = useRef(shown.settled)
  const lastStart = useRef(0)
  useLayoutEffect(() => {
    if (streaming && root.current) {
      lastStart.current = fadeInFrom(root.current, settled.current, performance.now(), lastStart.current)
    }
    settled.current = shown.settled
  }, [shown, streaming])
  useEffect(() => {
    if (!seen.streaming) return
    const timer = setTimeout(() => setSeen((current) => ({ ...current, streaming: false })), MAX_DELAY_MS + FADE_MS)
    return () => clearTimeout(timer)
  }, [seen])
  return { root, text: shown.text, streaming }
}
