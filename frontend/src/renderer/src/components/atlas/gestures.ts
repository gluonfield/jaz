import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import type { ArtifactMessage } from '@/components/artifacts/SandboxedFrame'

type Zoom = (delta: number, x: number, y: number, wheel?: boolean) => void

// This listener also runs in the opaque frame. Keep it self-contained.
function listen(target: HTMLElement | Window, zoom: Zoom, scroll?: (event: WheelEvent) => boolean) {
  const controller = new AbortController()
  const options = { capture: true, passive: false, signal: controller.signal }
  const on = <T extends Event>(name: string, handle: (event: T) => void) => target.addEventListener(name, handle as EventListener, options)
  const end = () => zoom(0, 0, 0)
  on('wheel', (event: WheelEvent) => {
    if (!event.deltaY) return
    if (!event.ctrlKey && !scroll?.(event)) return
    event.preventDefault()
    event.stopPropagation()
    zoom(-event.deltaY * (event.deltaMode ? 16 : 1) * (event.ctrlKey ? 0.015 : 0.0085), event.clientX, event.clientY, true)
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
    if (!previous && event.type === 'gesturechange' && event.scale > 0 && event.scale !== scale)
      zoom(Math.log(event.scale / scale), event.clientX, event.clientY)
    scale = event.scale || 1
  }
  on('gesturestart', gesture)
  on('gesturechange', gesture)
  on('gestureend', end)
  return () => controller.abort()
}

function zoomOnWheel(event: WheelEvent) {
  if (event.target instanceof Element && event.target.closest('.atlas-peek')) return false
  const scene = event.currentTarget instanceof Element && event.currentTarget.querySelector('.atlas-scene:not([inert])')
  return !!scene && !scene.querySelector('.atlas-reader') && scene.scrollHeight <= scene.clientHeight
}

const hostScript = `;(${listen.toString()})(window, (data, x, y, wheel) => parent.postMessage({ type: 'jaz:pinch', data, wheel }, '*'))`

export function useAtlasGestures(stage: RefObject<HTMLElement | null>, zoom: Zoom) {
  // One wheel stream may cross frame boundaries or outlive its original document.
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const input = useCallback<Zoom>(
    (delta, x, y, wheel) => {
      clearTimeout(timer.current)
      zoom(delta, x, y)
      if (wheel) timer.current = setTimeout(() => zoom(0, 0, 0), 140)
    },
    [zoom],
  )

  useLayoutEffect(() => {
    const stop = listen(stage.current!, input, zoomOnWheel)
    return () => {
      clearTimeout(timer.current)
      stop()
    }
  }, [input, stage])

  return useMemo(
    () => ({
      hostScript,
      receive(frame: HTMLIFrameElement, { type, data, wheel }: ArtifactMessage) {
        if (type !== 'jaz:pinch' || typeof data !== 'number' || !Number.isFinite(data) || frame.closest('[inert]')) return
        input(data, 0, 0, wheel === true)
      },
    }),
    [input],
  )
}
