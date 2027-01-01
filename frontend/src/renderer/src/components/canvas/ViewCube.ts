import * as THREE from 'three'
import type { CadCamera } from '@/components/canvas/cadCamera'
import { viewCubeScene } from '@/components/canvas/viewCubeScene'

const margin = 80
const shortcuts = [
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(0, 0, -1),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, -1, 0),
  new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(1, 0, 0),
]

export function viewCube(canvas: HTMLCanvasElement, navigation: CadCamera, redraw: () => void, anisotropy: number) {
  const cube = viewCubeScene(anisotropy)
  const camera = new THREE.OrthographicCamera(-margin, margin, margin, -margin, 0.1, 400)
  const events = new AbortController()
  const { signal } = events
  let down: PointerEvent | undefined

  function align() {
    camera.quaternion.copy(navigation.orbit.object.quaternion)
    camera.position.set(0, 0, 200).applyQuaternion(camera.quaternion)
    camera.updateMatrixWorld()
  }

  function pick(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect()
    const x = margin - (rect.right - event.clientX) * canvas.clientWidth / rect.width
    const y = margin - (event.clientY - rect.top) * canvas.clientHeight / rect.height
    if (Math.abs(x) > margin || Math.abs(y) > margin) return
    align()
    return cube.pick(camera, new THREE.Vector2(x / margin, y / margin))
  }

  function cancel() {
    down = undefined
  }

  function moved(event: PointerEvent) {
    return down && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 4
  }

  // OrbitControls owns pointer capture and drags, including drags starting on the cube.
  canvas.addEventListener('pointerdown', (event) => {
    down = event.isPrimary && event.button === 0 && pick(event) ? event : undefined
  }, { signal })
  canvas.addEventListener('pointermove', (event) => {
    if (moved(event)) cancel()
    if (cube.highlight(pick(event)?.target)) redraw()
  }, { signal })
  canvas.addEventListener('pointerup', (event) => {
    if (down?.pointerId !== event.pointerId) return
    const hit = !moved(event) && pick(event)
    cancel()
    if (hit) navigation.turn(hit.direction)
  }, { signal })
  canvas.addEventListener('pointerleave', () => {
    if (cube.highlight()) redraw()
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

  function render(renderer: THREE.WebGLRenderer) {
    align()
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const size = margin * 2
    renderer.autoClear = false
    renderer.clearDepth()
    renderer.setViewport(width - size, height - size, size, size)
    renderer.toneMapping = THREE.NeutralToneMapping
    renderer.render(cube.scene, camera)
    renderer.toneMapping = THREE.NoToneMapping
    renderer.setViewport(0, 0, width, height)
    renderer.autoClear = true
  }

  function dispose() {
    events.abort()
    cube.dispose()
  }

  return { render, dispose }
}
