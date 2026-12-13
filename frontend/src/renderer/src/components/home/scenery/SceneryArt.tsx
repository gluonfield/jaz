import { useEffect, useLayoutEffect, useRef } from 'react'
import { afterglow } from '@/components/home/scenery/afterglow'
import { beacon } from '@/components/home/scenery/beacon'
import { bloom } from '@/components/home/scenery/bloom'
import { crossing } from '@/components/home/scenery/crossing'
import { type Frame, type Landscape, renderLandscape } from '@/components/home/scenery/drawing'
import { lanterns } from '@/components/home/scenery/lanterns'
import { rings } from '@/components/home/scenery/rings'
import { useAppearance } from '@/lib/appearance'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { useShown } from '@/lib/hooks/useShown'
import type { Scenery } from '@/lib/scenery'
import { useTheme } from '@/lib/theme'

const landscapes: Record<Scenery, [Landscape, number]> = {
  afterglow: [afterglow, 471],
  crossing: [crossing, 612],
  rings: [rings, 753],
  beacon: [beacon, 894],
  lanterns: [lanterns, 1035],
  bloom: [bloom, 1176],
}

export function SceneryArt({ preview }: { preview?: Scenery }) {
  const { settings } = useAppearance()
  const scenery = preview ?? settings.scenery
  const reduced = useReducedEffectsMotion()
  const canvas = useRef<HTMLCanvasElement>(null)
  const frame = useRef<Frame | null>(null)
  const seconds = useRef(0)
  const { resolved } = useTheme()
  const shown = useShown(canvas)
  const playing = shown && !reduced && scenery === settings.scenery

  useLayoutEffect(() => {
    const [draw, seed] = landscapes[scenery]
    frame.current = renderLandscape(canvas.current!, draw, resolved === 'dark', seed)
    seconds.current = 0
    frame.current(0)
  }, [scenery, resolved, preview])

  useEffect(() => {
    if (!playing) return
    let last = performance.now()
    let id = requestAnimationFrame(tick)
    function tick(now: number) {
      const elapsed = now - last
      if (elapsed >= 32) {
        last = now
        seconds.current += Math.min(100, elapsed) / 1000
        frame.current!(seconds.current)
      }
      id = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(id)
  }, [playing])

  return (
    <canvas
      ref={canvas}
      aria-hidden
      width={preview ? 460 : 1560}
      height={preview ? 161 : 546}
      className={
        preview
          ? 'block w-full'
          : 'pointer-events-none block max-h-[47%] min-h-0 w-full shrink object-cover object-[50%_35%] mask-[linear-gradient(transparent,black_13%)]'
      }
    />
  )
}
