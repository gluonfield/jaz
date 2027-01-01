import { Vector3 } from 'three'
import { cadCamera } from '@/components/canvas/cadCamera'
import { viewCube } from '@/components/canvas/ViewCube'

const canvas = document.createElement('canvas')
canvas.width = 320
canvas.height = 640
canvas.style.transform = 'scale(0.75)'
document.body.append(canvas)
const navigation = cadCamera(10)
const { orbit } = navigation
const camera = orbit.object

function pointer(type: string, x: number, y: number) {
  const rect = canvas.getBoundingClientRect()
  canvas.dispatchEvent(new PointerEvent(type, {
    pointerId: 1,
    isPrimary: true,
    clientX: rect.right - (80 - x) * 0.75,
    clientY: rect.top + (80 - y) * 0.75,
  }))
}

function face(key: string) {
  canvas.dispatchEvent(new KeyboardEvent('keydown', { key }))
}

Object.assign(window, {
  scenario() {
    document.documentElement.classList.add('jaz-no-effects')
    let repaints = 0
    const cube = viewCube(canvas, navigation, () => {
      repaints++
    }, 1)
    navigation.resize(320, 640)
    camera.updateMatrixWorld()
    const edge = new Vector3(10, 0, 0).applyQuaternion(camera.quaternion).project(camera)
    const target = new Vector3(3, 4, -1)
    orbit.target.copy(target)
    camera.position.copy(target).add(new Vector3(-5, 0, 0))
    orbit.update()
    const position = camera.position.clone()
    navigation.resize(640, 320)
    const steady = camera.position.equals(position) && orbit.target.equals(target)

    const direction = () => camera.position.clone().sub(target).normalize().toArray().map((n) => Math.round(n) || 0)
    const views = Array.from('123456', (key) => {
      face(key)
      return direction()
    })
    const missed = []
    const signs = [-1, 0, 1]
    for (const x of signs) {
      for (const y of signs) {
        for (const z of signs) {
          const expected = new Vector3(x, y, z)
          if (!expected.lengthSq()) continue
          // Orbit just off each of the 26 views, then snap the centre of the cube.
          const start = expected.clone().add(new Vector3(0.16, -0.12, 0.08))
          camera.position.copy(target).add(start.setLength(5))
          orbit.update()
          pointer('pointerdown', 0, 0)
          pointer('pointerup', 0, 0)
          if (camera.position.distanceTo(expected.setLength(5).add(target)) > 1e-4) missed.push([x, y, z])
        }
      }
    }
    face('1')
    pointer('pointermove', 0, 0)
    pointer('pointermove', 1, 0)
    pointer('pointermove', 23, 0)
    pointer('pointerleave', 60, 60)
    const hoverRepaints = repaints
    pointer('pointerdown', 23, 0)
    pointer('pointerup', 24, 1)
    const edgePick = direction()
    face('5')
    pointer('pointerdown', 23, 0)
    pointer('pointermove', 10, 0)
    pointer('pointerup', 23, 0)
    const dragged = direction()
    face('6')
    pointer('pointerdown', 0, 23)
    pointer('pointercancel', 0, 23)
    pointer('pointerup', 0, 23)
    const cancelled = direction()
    cube.dispose()
    return {
      fits: edge.x > 0.8 && edge.x < 1,
      steady,
      views,
      missed,
      hoverRepaints,
      edgePick,
      dragged,
      cancelled,
      panned: orbit.target.equals(target),
      zoomed: Math.abs(orbit.getDistance() - 5) < 1e-6,
    }
  },
})
