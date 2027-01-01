import { afterglow } from '@/components/home/scenery/afterglow'
import { beacon } from '@/components/home/scenery/beacon'
import { bloom } from '@/components/home/scenery/bloom'
import { crossing } from '@/components/home/scenery/crossing'
import { drift } from '@/components/home/scenery/drift'
import { koi } from '@/components/home/scenery/koi'
import { lanterns } from '@/components/home/scenery/lanterns'
import { rings } from '@/components/home/scenery/rings'
import { type Frame, type Landscape, renderLandscape } from '@/components/home/scenery/drawing'
import type { Scenery } from '@/lib/scenery'

export type Scene = Exclude<Scenery, 'blank'>
export type StartScene = { canvas: OffscreenCanvas; scenery: Scene }
export type SceneOptions = { night: boolean; playing: boolean }

const landscapes: Record<Scene, [Landscape, number]> = {
  afterglow: [afterglow, 471],
  crossing: [crossing, 612],
  rings: [rings, 753],
  beacon: [beacon, 894],
  lanterns: [lanterns, 1035],
  bloom: [bloom, 1176],
  drift: [drift, 1317],
  koi: [koi, 738],
}

self.onmessage = ({ data, ports }: MessageEvent<StartScene>) => {
  const { canvas, scenery } = data
  const [draw, seed] = landscapes[scenery]
  const [port] = ports
  let night: boolean | undefined
  let paint: Frame
  let seconds = 0
  let last = 0
  let frame = 0
  function tick(now: number) {
    const elapsed = now - last
    if (elapsed >= 32) {
      last = now
      seconds += Math.min(100, elapsed) / 1000
      paint(seconds)
    }
    frame = requestAnimationFrame(tick)
  }
  port.onmessage = ({ data: options }: MessageEvent<SceneOptions | null>) => {
    cancelAnimationFrame(frame)
    if (!options) return port.close()
    if (night !== options.night) {
      night = options.night
      paint = renderLandscape(canvas, draw, night, seed)
      seconds = 0
      paint(seconds)
    }
    if (options.playing) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }
}
