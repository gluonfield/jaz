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

const landscapes: Record<Scene, [Landscape, number]> = {
  afterglow: [afterglow, 471],
  crossing: [crossing, 612],
  rings: [rings, 753],
  beacon: [beacon, 894],
  lanterns: [lanterns, 1035],
  bloom: [bloom, 1176],
}

export function SceneryArt({ reserveSpace }: { reserveSpace: boolean }) {
  const { settings } = useAppearance()
  const { scenery } = settings
  const reduced = useReducedEffectsMotion()
  const height = reserveSpace || scenery !== 'blank' ? 'max-h-[47%]' : 'max-h-0'
  const layer = scenery === 'rings'
    ? 'h-[100cqh] mask-[linear-gradient(#0002,#0004_42%,black_79%)]'
    : 'h-full mask-[linear-gradient(transparent,black_13%)]'
  return (
    <div
      aria-hidden
      className={`pointer-events-none relative -z-10 aspect-[20/7] min-h-0 w-full ${height} ${reduced ? '' : 'transition-[max-height] duration-300 ease-out'}`}
    >
      <AnimatePresence initial={false}>
        {scenery !== 'blank' && (
          <motion.div
            key={scenery}
            className={`absolute inset-x-0 bottom-0 not-only:mix-blend-plus-lighter ${layer}`}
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
  const width = preview ? 460 : space ? 1320 : 1560
  const planet = preview ? 'origin-bottom-right scale-200 object-bottom' : 'object-[74%_82%]'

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
      width={width}
      height={space ? width : width * H / W}
      className={`absolute inset-0 size-full object-cover ${space ? planet : 'object-[50%_35%]'}`}
    />
  )
}
