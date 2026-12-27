import type { ArtifactMessage } from '@/components/artifacts/SandboxedFrame'

type Zoom = (delta: number, x: number, y: number) => void

// This listener also runs in the opaque frame. Keep it self-contained.
function listen(target: HTMLElement | Window, zoom: Zoom, scroll?: (event: WheelEvent) => boolean) {
  const controller = new AbortController()
  const options = { capture: true, passive: false, signal: controller.signal }
  const on = <T extends Event>(name: string, handle: (event: T) => void) => target.addEventListener(name, handle as EventListener, options)
  const end = () => zoom(0, 0, 0)
  let timer: ReturnType<typeof setTimeout>
  on('wheel', (event: WheelEvent) => {
    if (!event.deltaY) return
    if (!event.ctrlKey && !scroll?.(event)) return
    event.preventDefault()
    event.stopPropagation()
    zoom(-event.deltaY * (event.deltaMode ? 16 : 1) * (event.ctrlKey ? 0.015 : 0.0085), event.clientX, event.clientY)
    clearTimeout(timer)
    timer = setTimeout(end, 140)
  })
  let previous = 0
  const touch = (event: TouchEvent) => {
    if (event.touches.length !== 2) {
      if (previous) end()
      previous = 0
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const [a, b] = event.touches
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    if (previous && distance && distance !== previous) zoom(Math.log(distance / previous), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
    previous = distance
  }
  for (const name of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) on(name, touch)
  let scale = 1
  const gesture = (event: MouseEvent & { scale: number }) => {
    event.preventDefault()
    if (!previous && event.type === 'gesturechange' && event.scale > 0) zoom(Math.log(event.scale / scale), event.clientX, event.clientY)
    scale = event.scale || 1
  }
  on('gesturestart', gesture)
  on('gesturechange', gesture)
  on('gestureend', end)
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}

export const pinchBridge = {
  hostScript: `;(${listen.toString()})(window, delta => parent.postMessage({ type: 'jaz:pinch', data: delta }, '*'))`,
  receive(frame: HTMLIFrameElement, message: ArtifactMessage) {
    if (message.type !== 'jaz:pinch' || !Number.isFinite(message.data) || frame.closest('[inert]')) return
    frame.dispatchEvent(new CustomEvent('pinch', { bubbles: true, detail: message.data }))
  },
}

export function listenToAtlas(stage: HTMLElement, zoom: Zoom) {
  const stop = listen(stage, zoom, (event) => {
    if (event.target instanceof Element && event.target.closest('.atlas-peek')) return false
    const scene = stage.querySelector('.atlas-scene:not([inert])')
    return !!scene && !scene.querySelector('.atlas-reader') && scene.scrollHeight <= scene.clientHeight
  })
  const pinch = (event: Event) => zoom((event as CustomEvent<number>).detail, 0, 0)
  stage.addEventListener('pinch', pinch)
  return () => {
    stop()
    stage.removeEventListener('pinch', pinch)
  }
}
