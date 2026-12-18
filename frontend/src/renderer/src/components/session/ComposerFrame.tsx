import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { type ComponentProps, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RAINBOW_BEAM, beam } from '@/components/ui/rainbow'
import { useComposerRingColors, useEffectsEnabled } from '@/lib/appearance'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

const RADIUS = 24

// Borderless capsule, agent-council style: the surface tone IS the card. While
// focused a rainbow conic ring circles it; with effects off the ring is a calm
// static border that never animates.
export function ComposerFrame({ className = '', ...content }: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  const reducedMotion = useReducedMotion()
  const still = useReducedEffectsMotion()
  const effectsEnabled = useEffectsEnabled()
  const ringColors = useComposerRingColors()
  const ring = ringColors.length ? beam(ringColors) : RAINBOW_BEAM
  // autoFocus lands before React's focus listeners attach; sync the ring state.
  useEffect(() => {
    if (ref.current?.contains(document.activeElement)) setFocused(true)
  }, [])
  // The card opens downward from the height it shows as its content grows,
  // and follows it at once as it shrinks, so a sent draft closes in the frame
  // the thread takes the message. Only what hangs below its bottom edge is
  // clipped meanwhile, so previews rising from its chips stay whole.
  useLayoutEffect(() => {
    const card = cardRef.current!
    const content = contentRef.current!
    let shown = content.offsetHeight
    let opening: Animation | undefined
    const observer = new ResizeObserver(() => {
      const from = opening?.playState === 'running' ? card.offsetHeight : shown
      opening?.cancel()
      shown = content.offsetHeight
      if (!still && shown > from) {
        opening = card.animate({ height: [`${from}px`, `${shown}px`] }, { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
      }
    })
    observer.observe(content)
    return () => {
      observer.disconnect()
      opening?.cancel()
    }
  }, [still])
  return (
    <div
      ref={ref}
      style={{ borderRadius: RADIUS }}
      className={`relative transition-shadow ${effectsEnabled ? '' : focused ? 'ring-2 ring-primary' : 'ring-1 ring-border'}`}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      <AnimatePresence>
        {focused && effectsEnabled ? (
          <motion.div
            key="ring"
            aria-hidden
            className="pointer-events-none absolute -inset-[2px]"
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              ...(reducedMotion ? {} : { '--ring-angle': ['0deg', '360deg'] }),
            }}
            exit={{ opacity: 0 }}
            transition={{
              opacity: { duration: 0.25, ease: 'easeOut' },
              '--ring-angle': { duration: 2.6, ease: 'linear', repeat: Infinity },
            }}
          >
            {/* glow trailing the comet, bleeding softly outside the card */}
            <div
              className="absolute -inset-[4px] opacity-50 blur-[10px]"
              style={{ background: ring, borderRadius: RADIUS + 6 }}
            />
            {/* the comet itself; the card's opaque surface covers the center */}
            <div className="absolute inset-0" style={{ background: ring, borderRadius: RADIUS + 2 }} />
          </motion.div>
        ) : null}
      </AnimatePresence>
      <div ref={cardRef} style={{ borderRadius: RADIUS }} className="relative bg-surface [clip-path:inset(-100vh_-100vw_0)]">
        <div ref={contentRef} {...content} className={className} />
      </div>
    </div>
  )
}
