import { MathUtils, PerspectiveCamera, Spherical, type Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { motionReduced } from '@/lib/motionReduced'

const fov = 30
const halfFov = MathUtils.degToRad(fov / 2)
const smoothTime = 350

export type CadCamera = ReturnType<typeof cadCamera>

export function cadCamera(modelRadius: number) {
  const distance = 1.08 * modelRadius / Math.sin(halfFov)
  const camera = new PerspectiveCamera(fov, 1, modelRadius / 100, modelRadius * 40)
  camera.position.set(1, 0.85, 1).setLength(distance)
  const orbit = new OrbitControls(camera)
  let frame = 0

  function resize(width: number, height: number) {
    // Keep the field of view fixed on the shorter side, including in a narrow split.
    camera.aspect = width / height
    camera.fov = 2 * MathUtils.radToDeg(Math.atan(Math.tan(halfFov) / Math.min(1, camera.aspect)))
    camera.updateProjectionMatrix()
  }

  function stop() {
    cancelAnimationFrame(frame)
  }
  orbit.addEventListener('start', stop)

  function turn(direction: Vector3) {
    stop()
    const { theta, phi } = new Spherical().setFromVector3(direction)
    const startTheta = orbit.getAzimuthalAngle()
    const startPhi = orbit.getPolarAngle()
    const delta = theta - startTheta
    const shortest = Math.atan2(Math.sin(delta), Math.cos(delta))
    const radius = orbit.getDistance()
    const start = performance.now()
    const instant = motionReduced()
    const step = (now: number) => {
      const elapsed = 2 * Math.max(0, now - start) / smoothTime
      const remaining = (1 + elapsed) * Math.exp(-elapsed)
      const t = instant || remaining < 0.0001 ? 1 : 1 - remaining
      camera.position.setFromSphericalCoords(radius, MathUtils.lerp(startPhi, phi, t), startTheta + shortest * t).add(orbit.target)
      orbit.update()
      if (t < 1) frame = requestAnimationFrame(step)
    }
    step(start)
  }

  return { orbit, turn, resize, stop }
}
