import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { type ComponentProps, useEffect, useRef, useState } from 'react'
import { RAINBOW_BEAM, beam } from '@/components/ui/rainbow'
import { useComposerRingColors, useEffectsEnabled } from '@/lib/appearance'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { useEasedHeight } from '@/lib/hooks/useEasedHeight'

// Borderless capsule, agent-council style: the surface tone IS the card. While
// focused a rainbow conic ring circles it; with effects off the ring is a calm
// static border that never animates.
export function ComposerFrame({ className = '', ...content }: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  const reducedMotion = useReducedMotion()
  const still = useReducedEffectsMotion()
  const card = useEasedHeight(!still)
  const effectsEnabled = useEffectsEnabled()
  const ringColors = useComposerRingColors()
  const ring = ringColors.length ? beam(ringColors) : RAINBOW_BEAM
  // autoFocus lands before React's focus listeners attach; sync the ring state.
  useEffect(() => {
    if (ref.current?.contains(document.activeElement)) setFocused(true)
  }, [])
  return (
    <div
      ref={ref}
      className={`relative rounded-composer transition-shadow ${effectsEnabled ? '' : focused ? 'ring-2 ring-primary' : 'ring-1 ring-border'}`}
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
              className="absolute -inset-[4px] rounded-[calc(var(--radius-composer)+6px)] opacity-50 blur-[10px]"
              style={{ background: ring }}
            />
            {/* the comet itself; the card's opaque surface covers the center */}
            <div className="absolute inset-0 rounded-[calc(var(--radius-composer)+2px)]" style={{ background: ring }} />
          </motion.div>
        ) : null}
      </AnimatePresence>
      {/* While the card glides open it hides only what hangs below its bottom
          edge, so previews rising from its chips stay whole. */}
      <div ref={card} className="relative rounded-composer bg-surface [clip-path:inset(-100vh_-100vw_0)]">
        <div {...content} className={className} />
      </div>
    </div>
  )
}
