import { useEffect, useLayoutEffect, useRef } from 'react'
import { afterglow } from '@/components/home/scenery/afterglow'
import { beacon } from '@/components/home/scenery/beacon'
import { bloom } from '@/components/home/scenery/bloom'
import { crossing } from '@/components/home/scenery/crossing'
import { type Frame, type Landscape, renderLandscape } from '@/components/home/scenery/drawing'
import { lanterns } from '@/components/home/scenery/lanterns'
import { rings } from '@/components/home/scenery/rings'
import { DitherTerrain } from '@/components/launch/DitherArt'
import { useShown } from '@/lib/hooks/useShown'
import { isLiveScenery, type LiveScenery, type Scenery } from '@/lib/scenery'
import { useTheme } from '@/lib/theme'

const landscapes: Record<LiveScenery, [Landscape, number]> = {
  afterglow: [afterglow, 471],
  crossing: [crossing, 612],
  rings: [rings, 753],
  beacon: [beacon, 894],
  lanterns: [lanterns, 1035],
  bloom: [bloom, 1176],
}

type Props<Name extends Scenery = Scenery> = { scenery: Name; animate: boolean; preview?: boolean }

export function SceneryArt({ scenery, animate, preview = false }: Props) {
  if (!isLiveScenery(scenery)) {
    return (
      <DitherTerrain
        scenery={scenery}
        dot={preview ? 1 : 3}
        className={preview ? 'h-[139px] [zoom:0.5]' : 'flex min-h-0 shrink flex-col justify-end'}
      />
    )
  }
  return <LiveLandscape key={scenery} scenery={scenery} animate={animate} preview={preview} />
}

function LiveLandscape({ scenery, animate, preview }: Props<LiveScenery>) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const frame = useRef<Frame | null>(null)
  const seconds = useRef(0)
  const { resolved } = useTheme()
  const shown = useShown(canvas)
  const playing = shown && animate

  useLayoutEffect(() => {
    const [draw, seed] = landscapes[scenery]
    frame.current = renderLandscape(canvas.current!, draw, resolved === 'dark', seed)
    frame.current(seconds.current)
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
