import * as THREE from 'three'
import type { CadCamera } from '@/components/canvas/cadCamera'
import { margin, viewCubeScene, views } from '@/components/canvas/viewCubeScene'

const shortcuts = Object.values(views)
export const faceShortcuts = Object.keys(views).map((name, i) => `${i + 1} ${name}`).join(', ')

export function viewCube(canvas: HTMLCanvasElement, navigation: CadCamera, redraw: () => void, anisotropy: number) {
  const cube = viewCubeScene(navigation.orbit.object.quaternion, anisotropy)
  const events = new AbortController()
  const { signal } = events
  let down: PointerEvent | undefined

  function point(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect()
    const x = margin - (rect.right - event.clientX) * canvas.clientWidth / rect.width
    const y = margin - (event.clientY - rect.top) * canvas.clientHeight / rect.height
    if (Math.abs(x) <= margin && Math.abs(y) <= margin) return new THREE.Vector2(x / margin, y / margin)
  }

  function cancel() {
    down = undefined
  }

  function moved(event: PointerEvent) {
    return down && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 4
  }

  // OrbitControls owns pointer capture and drags, including drags starting on the cube.
  canvas.addEventListener('pointerdown', (event) => {
    down = event.isPrimary && event.button === 0 && cube.pick(point(event)) ? event : undefined
  }, { signal })
  canvas.addEventListener('pointermove', (event) => {
    if (moved(event)) cancel()
    if (cube.hover(point(event))) redraw()
  }, { signal })
  canvas.addEventListener('pointerup', (event) => {
    if (down?.pointerId !== event.pointerId) return
    const direction = !moved(event) && cube.pick(point(event))
    cancel()
    if (direction) navigation.turn(direction)
  }, { signal })
  canvas.addEventListener('pointerleave', () => {
    if (cube.hover()) redraw()
  }, { signal })
  canvas.addEventListener('pointercancel', cancel, { signal })
  canvas.addEventListener('lostpointercapture', cancel, { signal })
  window.addEventListener('blur', cancel, { signal })
  canvas.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const direction = shortcuts[Number(event.key) - 1]
    if (!direction) return
    event.preventDefault()
    navigation.turn(direction)
  }, { signal })

  signal.addEventListener('abort', cube.dispose)
  return { render: cube.render, dispose: () => events.abort() }
}
