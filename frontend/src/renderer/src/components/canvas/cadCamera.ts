import { MathUtils, PerspectiveCamera } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { motionReduced } from '@/lib/motionReduced'

const fov = 30
const halfFov = MathUtils.degToRad(fov / 2)

export type CadCamera = ReturnType<typeof cadCamera>

export function cadCamera(modelRadius: number) {
  const distance = 1.08 * modelRadius / Math.sin(halfFov)
  const camera = new PerspectiveCamera(fov, 1, modelRadius / 100, modelRadius * 40)
  camera.position.set(1, 0.85, 1).setLength(distance)
  const orbit = new OrbitControls(camera)
  const homeTheta = orbit.getAzimuthalAngle()
  const homePhi = orbit.getPolarAngle()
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

  function turn(theta: number, phi: number) {
    stop()
    const startTheta = orbit.getAzimuthalAngle()
    const startPhi = orbit.getPolarAngle()
    const delta = theta - startTheta
    const shortest = Math.atan2(Math.sin(delta), Math.cos(delta))
    const radius = orbit.getDistance()
    const start = performance.now()
    const duration = motionReduced() ? 0 : 320
    const step = (now: number) => {
      const t = duration ? MathUtils.smoothstep(now - start, 0, duration) : 1
      camera.position.setFromSphericalCoords(radius, MathUtils.lerp(startPhi, phi, t), startTheta + shortest * t).add(orbit.target)
      orbit.update()
      if (t < 1) frame = requestAnimationFrame(step)
    }
    step(start)
  }

  function fit() {
    stop()
    camera.position.sub(orbit.target).setLength(distance)
    orbit.target.set(0, 0, 0)
    orbit.update()
  }

  function home() {
    fit()
    turn(homeTheta, homePhi)
  }

  return { orbit, turn, fit, home, resize, stop }
}
