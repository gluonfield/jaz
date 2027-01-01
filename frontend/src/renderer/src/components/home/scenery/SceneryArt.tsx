import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { H, W, renderSky } from '@/components/home/scenery/drawing'
import type { Scene, SceneOptions, StartScene } from '@/components/home/scenery/scenery.worker'
import SceneryWorker from '@/components/home/scenery/scenery.worker?worker'
import { useAppearance } from '@/lib/appearance'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { useShown } from '@/lib/hooks/useShown'
import { useTheme } from '@/lib/theme'

const thumbnails: Record<Scene, string> = {
  afterglow: 'object-center',
  crossing: 'object-[62%_50%]',
  rings: 'object-[50%_90%] dark:origin-bottom-right dark:scale-200 dark:object-[74%_82%]',
  beacon: 'object-left',
  lanterns: 'object-[96%_50%]',
  bloom: 'object-[12%_50%]',
  drift: 'origin-right scale-125 object-right',
  koi: 'object-left',
}

function Sky() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { resolved } = useTheme()
  useLayoutEffect(() => {
    renderSky(canvas.current!, resolved === 'dark')
  }, [resolved])

  return (
    <canvas
      ref={canvas}
      width={W}
      height={H * 2}
      className="absolute inset-0 size-full object-cover mask-[linear-gradient(transparent_48%,#0002_57%,#0009_68%,black_84%)]"
    />
  )
}

export function SceneryArt() {
  const { settings } = useAppearance()
  const { scenery } = settings
  const reduced = useReducedEffectsMotion()
  const space = scenery === 'rings'
  const layer = space
    ? 'h-[62%] mask-[linear-gradient(transparent,#0004_30%,black_78%)]'
    : 'aspect-[20/7] max-h-[38%] mask-[linear-gradient(transparent,black_17%)]'
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
      <AnimatePresence initial={false}>
        {scenery !== 'blank' && (
          <motion.div
            key={scenery}
            className="absolute inset-0 not-only:mix-blend-plus-lighter"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.32, ease: [0.22, 0.68, 0.32, 1] }}
          >
            {!space && <Sky />}
            <div className={`absolute inset-x-0 bottom-0 w-full ${layer}`}>
              <SceneCanvas scenery={scenery} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// Home and the settings thumbnails share one painter while mounted.
let painter: Worker | undefined
let scenes = 0

export function SceneCanvas({ scenery, preview = false }: { scenery: Scene; preview?: boolean }) {
  const { settings } = useAppearance()
  const reduced = useReducedEffectsMotion()
  const host = useRef<HTMLDivElement>(null)
  const control = useRef<MessagePort>(null)
  const { resolved } = useTheme()
  const shown = useShown(host)
  const playing = shown && !reduced && scenery === settings.scenery

  useEffect(() => {
    const space = scenery === 'rings'
    const width = preview ? 460 : space ? 1680 : 2400
    const position = preview ? thumbnails[scenery] : space ? 'object-[74%_82%]' : 'object-[50%_35%]'
    // A transferred canvas cannot be reused when React remounts the effect.
    const element = document.createElement('canvas')
    element.className = `absolute inset-0 size-full object-cover ${position}`
    element.width = width
    element.height = space ? width : width * H / W
    const canvas = element.transferControlToOffscreen()
    const { port1, port2 } = new MessageChannel()
    painter ??= new SceneryWorker()
    painter.postMessage({ canvas, scenery } satisfies StartScene, [canvas, port2])
    scenes++
    host.current!.append(element)
    control.current = port1
    return () => {
      port1.postMessage(null)
      port1.close()
      element.remove()
      if (--scenes === 0) {
        painter!.terminate()
        painter = undefined
      }
    }
  }, [scenery, preview])

  useEffect(() => {
    control.current!.postMessage({ night: resolved === 'dark', playing } satisfies SceneOptions)
  }, [scenery, preview, resolved, playing])

  return <div ref={host} aria-hidden className="absolute inset-0" />
}
