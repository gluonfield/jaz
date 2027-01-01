import { useEffect, useRef } from 'react'
import { useReducedMotion } from 'motion/react'

const BAR_COUNT = 73
const BAR_INTERVAL = 70

export function DictationWaveform({ level }: { level: number }) {
  const trackRef = useRef<SVGGElement>(null)
  const currentLevel = useRef(level)
  const reducedMotion = useReducedMotion()

  useEffect(() => {
    currentLevel.current = level
  }, [level])

  useEffect(() => {
    const track = trackRef.current
    if (!track) {
      return
    }
    const bars = Array.from(track.children)
    let levels = Array<number>(BAR_COUNT).fill(0)
    let smoothedLevel = 0
    let sampledAt = performance.now()
    let previousFrame = sampledAt
    let peak = 0.03
    let frame = 0

    const draw = (now: number) => {
      const dt = Math.max(0, now - previousFrame)
      previousFrame = now
      // Smoothly track mic envelope so bursts feel liquid rather than jagged.
      const envRate = currentLevel.current > smoothedLevel ? 75 : 150
      const envBlend = 1 - Math.exp(-dt / envRate)
      smoothedLevel += (currentLevel.current - smoothedLevel) * envBlend

      const elapsed = Math.max(0, now - sampledAt)
      const count = Math.min(BAR_COUNT, Math.floor(elapsed / BAR_INTERVAL))
      if (count > 0) {
        levels = [...levels.slice(count), ...Array<number>(count).fill(smoothedLevel)]
        sampledAt = now - elapsed % BAR_INTERVAL
      }
      const peakBlend = 1 - Math.exp(-dt / 140)
      peak += (Math.max(0.03, ...levels) - peak) * peakBlend

      const offset = reducedMotion ? 0 : (elapsed % BAR_INTERVAL) / BAR_INTERVAL * 6
      track.setAttribute('transform', `translate(${-offset} 0)`)
      const time = now / 1000
      for (let index = 0; index < BAR_COUNT; index++) {
        const position = index / (BAR_COUNT - 1)
        const raw = Math.min(1, Math.max(0, (levels[index] / peak - 0.1) / 0.9))
        // Subtle idle wave keeps the meter visibly alive during pauses without
        // competing with real speech amplitude.
        const idle = reducedMotion ? 0 : 0.05 + 0.04 * (0.5 + 0.5 * Math.sin(time * 2.8 - index * 0.28))
        const strength = reducedMotion ? Math.max(raw, 0.12) : Math.max(raw, idle)
        const height = 3.5 + strength * 26
        bars[index].setAttribute('y', String((32 - height) / 2))
        bars[index].setAttribute('height', String(height))
        const fade = 0.24 + position * 0.76
        bars[index].setAttribute('opacity', String((0.26 + strength * 0.74) * fade))
      }
      if (!reducedMotion) {
        frame = requestAnimationFrame(draw)
      }
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [reducedMotion])

  return (
    <svg
      className="h-4 w-full overflow-hidden text-[var(--dictation-blue)] [mask-image:linear-gradient(to_right,transparent,black_10%,black_96%,transparent)]"
      viewBox="0 0 432 32"
      preserveAspectRatio="none"
      aria-hidden
    >
      <g ref={trackRef} className="will-change-transform">
        {Array.from({ length: BAR_COUNT }, (_, index) => (
          <rect key={index} x={index * 6 + 1} y={14.25} width={3} height={3.5} rx={1.5} fill="currentColor" opacity={0.18} />
        ))}
      </g>
    </svg>
  )
}
