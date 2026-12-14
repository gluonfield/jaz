import { useEffect, useRef } from 'react'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

const SPRING =
  'linear(0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1)'

// The triad springs a third of a turn and holds before the next.
const ORBIT: Keyframe[] = [
  { offset: 0, transform: 'rotate(0deg)', easing: SPRING },
  { offset: 0.3, transform: 'rotate(120deg)' },
  { offset: 0.333, transform: 'rotate(120deg)', easing: SPRING },
  { offset: 0.633, transform: 'rotate(240deg)' },
  { offset: 0.666, transform: 'rotate(240deg)', easing: SPRING },
  { offset: 0.966, transform: 'rotate(360deg)' },
  { offset: 1, transform: 'rotate(360deg)' },
]

const POP: Keyframe[] = [{ transform: 'scale(1.45)' }, { transform: 'none' }]
const POP_GAP = 1000

// A thread at work: a running star and two ink stars snapping round a
// triangle, at half pace while thinking. Each new `progress` pops it, at most
// once a second; reduced motion holds it still.
export function WorkingConstellation({ size, thinking = false, progress }: { size: number; thinking?: boolean; progress?: string }) {
  const reduced = useReducedEffectsMotion()
  const svg = useRef<SVGSVGElement>(null)
  const triad = useRef<SVGGElement>(null)
  const orbit = useRef<Animation | null>(null)
  const popped = useRef({ progress, at: 0 })
  useEffect(() => {
    if (reduced) {
      return
    }
    orbit.current = triad.current!.animate(ORBIT, { duration: 2400, iterations: Infinity })
    return () => orbit.current?.cancel()
  }, [reduced])
  useEffect(() => {
    orbit.current?.updatePlaybackRate(thinking ? 0.5 : 1)
  }, [thinking, reduced])
  useEffect(() => {
    const now = performance.now()
    if (reduced || progress === popped.current.progress || now - popped.current.at < POP_GAP) {
      return
    }
    popped.current = { progress, at: now }
    svg.current!.animate(POP, { duration: 400, easing: 'ease-out' })
  }, [progress, reduced])
  return (
    <svg ref={svg} aria-hidden viewBox="0 0 24 24" width={size} height={size} className="shrink-0 overflow-visible">
      <g ref={triad} className="origin-[12px_12px] [transform-box:view-box]">
        <path d="M12 3.5 19.4 16.25H4.6Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" opacity="0.7" className="text-ink-3" />
        <circle cx="12" cy="3.5" r="3" className="fill-running" />
        <circle cx="19.4" cy="16.25" r="3" className="fill-ink" />
        <circle cx="4.6" cy="16.25" r="3" className="fill-ink" />
      </g>
    </svg>
  )
}
