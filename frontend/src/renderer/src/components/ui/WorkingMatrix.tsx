import { useEffect, useRef } from 'react'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { useShown } from '@/lib/hooks/useShown'

// How much of the theme's strong accent an unlit cell keeps: enough to show
// the grid on a selected row in any theme.
const DIM = 0.25

// A cell lights at the start of each beat and fades over its first third.
const FLASH: Keyframe[] = [{ opacity: DIM }, { opacity: 1, offset: 0.06 }, { opacity: DIM, offset: 0.38 }, { opacity: DIM }]

// Each pattern's beat, in seconds, and when each cell lights within it, row
// by row: a ripple out from the centre, a scan across, a soft flicker.
const PATTERNS = {
  ripple: { beat: 1.1, at: [0.24, 0.12, 0.24, 0.12, 0, 0.12, 0.24, 0.12, 0.24] },
  scan: { beat: 1, at: [0, 0.1, 0.2, 0.1, 0.2, 0.3, 0.2, 0.3, 0.4] },
  think: { beat: 1.6, at: [0, 0.55, 0.25, 0.8, 0.4, 0.1, 0.65, 0.3, 0.95] },
}

// The cells that stay lit when motion is off: a plus.
const STILL = [1, 3, 4, 5, 7]

// A thread at work: a 3×3 grid of accent cells looping a pattern. Each
// new `step` starts the pattern over, at most once a beat; reduced motion
// holds a plus.
export function WorkingMatrix({ size, pattern, step }: { size: number; pattern: keyof typeof PATTERNS; step?: string }) {
  const reduced = useReducedEffectsMotion()
  const grid = useRef<SVGSVGElement>(null)
  const shown = useShown(grid)
  const loop = useRef<Animation[]>([])
  const started = useRef({ step, at: 0 })
  useEffect(() => {
    if (reduced || !shown) {
      return
    }
    const { beat, at } = PATTERNS[pattern]
    loop.current = [...grid.current!.children].map((cell, index) =>
      cell.animate(FLASH, { duration: beat * 1000, delay: at[index] * 1000, iterations: Infinity, easing: 'ease-out' }),
    )
    return () => {
      loop.current.forEach((animation) => animation.cancel())
      loop.current = []
    }
  }, [pattern, reduced, shown])
  useEffect(() => {
    const now = performance.now()
    if (step === started.current.step || now - started.current.at < PATTERNS[pattern].beat * 1000) {
      return
    }
    started.current = { step, at: now }
    loop.current.forEach((animation) => {
      animation.currentTime = 0
    })
  }, [step, pattern])
  return (
    <svg ref={grid} aria-hidden viewBox="0 0 10 10" width={size} height={size} className="shrink-0 fill-primary-strong">
      {Array.from({ length: 9 }, (_, index) => (
        <rect
          key={index}
          x={(index % 3) * 3.8}
          y={Math.floor(index / 3) * 3.8}
          width="2.4"
          height="2.4"
          rx="0.7"
          opacity={reduced && STILL.includes(index) ? 1 : DIM}
        />
      ))}
    </svg>
  )
}
