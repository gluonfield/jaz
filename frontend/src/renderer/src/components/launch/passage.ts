import { between, timing, type Scene } from '@/components/launch/afterglow/motion'
import { createAfterglow } from '@/components/launch/afterglow/renderer'
import { HORIZON } from '@/components/launch/afterglow/sky'
import { getAppearance } from '@/lib/appearance'

const SETTLE_MS = 120
const CANCEL_MS = 240

export interface Passage {
  // Only change the app behind the canvas after it covers the old workspace.
  shut: Promise<void>
  arrive: () => Promise<void>
  cancel: () => void
}

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Destination = Exclude<Scene, { kind: 'launch' | 'bot' }> | {
  kind: 'bot'
  tone: string
  name: string
  mount: (title: HTMLElement) => () => void
}

export function crossLine(scene: Destination): Passage | undefined {
  if (!getAppearance().effects || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const stage = document.createElement('div')
  stage.role = 'status'
  stage.ariaLabel = scene.kind === 'bot' ? `Waking ${scene.name}` : `Switching to ${scene.name}`
  stage.className = 'fixed inset-0 [-webkit-app-region:no-drag]'
  stage.style.zIndex = scene.kind === 'connect' ? '121' : 'calc(var(--z-modal) + 2)'
  const canvas = stage.appendChild(document.createElement('canvas'))
  canvas.className = 'size-full'
  document.body.append(stage)
  const light = createAfterglow(canvas, scene)
  if (!light) {
    stage.remove()
    return
  }
  const bot = scene.kind === 'bot' ? mountBot(stage, scene.mount) : null
  const { shut, named, open } = timing[scene.kind]
  // Scrub the workspace zoom with the aperture. On cancellation it plays back to full size.
  const depth = bot ? null : document.getElementById('root')?.animate({ scale: [0.94, 1] }, CANCEL_MS)
  depth?.pause()
  const since = performance.now()
  let opens = Infinity
  let frame = 0
  const tick = () => {
    const now = performance.now()
    const t = now - since
    const door = light.draw(t, between(now, opens, open))
    if (depth?.playState === 'paused') depth.currentTime = door * CANCEL_MS
    bot?.draw(t, between(now, opens, 100))
    frame = requestAnimationFrame(tick)
  }
  const end = () => {
    if (!frame) return
    cancelAnimationFrame(frame)
    frame = 0
    canvas.removeEventListener('webglcontextlost', end)
    depth?.cancel()
    stage.remove()
    light.dispose()
    bot?.unmount()
  }
  canvas.addEventListener('webglcontextlost', end, { once: true })
  tick()
  return {
    shut: wait(shut),
    // Timers finish the passage even in a hidden window where frames are paused.
    arrive: async () => {
      if (!frame) return
      opens = Math.max(since + named, performance.now() + SETTLE_MS)
      await wait(opens + open - performance.now())
      end()
    },
    cancel: () => {
      if (!frame) return
      depth?.play()
      stage.animate({ opacity: 0 }, { duration: CANCEL_MS, fill: 'forwards' })
      void wait(CANCEL_MS).then(end)
    },
  }
}

function mountBot(stage: HTMLElement, mount: (title: HTMLElement) => () => void) {
  const behind = stage.appendChild(document.createElement('div'))
  behind.className = 'absolute inset-x-0 flex h-[112px] items-end justify-center overflow-hidden'
  behind.style.top = `calc(${HORIZON * 100}% - 116px)`
  const title = behind.appendChild(document.createElement('span'))
  title.className = 'origin-bottom whitespace-nowrap text-[84px] font-semibold leading-[112px] tracking-[-0.04em] text-[#fff7ea]'
  const unmount = mount(title)
  const fit = Math.min(1, (0.84 * innerWidth) / title.offsetWidth)
  return {
    unmount,
    draw(t: number, leaving: number) {
      title.style.opacity = String(1 - leaving)
      title.style.transform = `translateY(${114 * (1 - between(t, 680, 460)) ** 3}px) scale(${fit})`
    },
  }
}
