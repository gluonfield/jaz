import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { afterglow } from '@/components/home/scenery/afterglow'
import { beacon } from '@/components/home/scenery/beacon'
import { bloom } from '@/components/home/scenery/bloom'
import { crossing } from '@/components/home/scenery/crossing'
import { H, W, type Frame, type Landscape, renderLandscape } from '@/components/home/scenery/drawing'
import { lanterns } from '@/components/home/scenery/lanterns'
import { rings } from '@/components/home/scenery/rings'
import { useAppearance } from '@/lib/appearance'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { useShown } from '@/lib/hooks/useShown'
import type { Scenery } from '@/lib/scenery'
import { useTheme } from '@/lib/theme'

type Scene = Exclude<Scenery, 'blank'>

const landscapes: Record<Scene, [Landscape, number, string]> = {
  afterglow: [afterglow, 471, 'object-center'],
  crossing: [crossing, 612, 'object-[62%_50%]'],
  rings: [rings, 753, 'origin-bottom-right scale-200 object-bottom'],
  beacon: [beacon, 894, 'object-[21%_50%]'],
  lanterns: [lanterns, 1035, 'object-[96%_50%]'],
  bloom: [bloom, 1176, 'object-[12%_50%]'],
}

export function SceneryArt() {
  const { settings } = useAppearance()
  const { scenery } = settings
  const reduced = useReducedEffectsMotion()
  const layer = scenery === 'rings'
    ? 'h-full mask-[linear-gradient(#0002,#0004_42%,black_79%)]'
    : 'aspect-[20/7] max-h-[47%] mask-[linear-gradient(transparent,black_13%)]'
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
      <AnimatePresence initial={false}>
        {scenery !== 'blank' && (
          <motion.div
            key={scenery}
            className={`absolute inset-x-0 bottom-0 w-full not-only:mix-blend-plus-lighter ${layer}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.32, ease: [0.22, 0.68, 0.32, 1] }}
          >
            <SceneCanvas scenery={scenery} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export function SceneCanvas({ scenery, preview = false }: { scenery: Scene; preview?: boolean }) {
  const { settings } = useAppearance()
  const reduced = useReducedEffectsMotion()
  const canvas = useRef<HTMLCanvasElement>(null)
  const frame = useRef<Frame | null>(null)
  const seconds = useRef(0)
  const { resolved } = useTheme()
  const shown = useShown(canvas)
  const playing = shown && !reduced && scenery === settings.scenery
  const space = scenery === 'rings'
  const width = preview ? 460 : space ? 1680 : 2400
  const [draw, seed, thumbnail] = landscapes[scenery]
  const position = preview ? thumbnail : space ? 'object-[74%_82%]' : 'object-[50%_35%]'

  useLayoutEffect(() => {
    frame.current = renderLandscape(canvas.current!, draw, resolved === 'dark', seed)
    seconds.current = 0
    frame.current(0)
  }, [draw, seed, resolved, width])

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
      width={width}
      height={space ? width : width * H / W}
      className={`absolute inset-0 size-full object-cover ${position}`}
    />
  )
}
