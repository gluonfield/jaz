export const SHUT_MS = 480
export const OPEN_MS = 620

export type Scene =
  | { kind: 'launch' }
  | { kind: 'connect'; name: string; distance: number }
  | { kind: 'switch'; name: string; distance: number; tone: string }
  | { kind: 'bot'; tone: string }

export const between = (now: number, start: number, span: number) => Math.min(1, Math.max(0, (now - start) / span))
const smooth = (t: number) => t * t * (3 - 2 * t)
const ease = (t: number) => t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3

// The shutter is opaque while the workspace changes. Travel and letter formation
// can finish independently of the connection, leaving the particle field alive.
export function motion(scene: Scene, ms: number, opening: number) {
  const closing = scene.kind === 'switch' || scene.kind === 'bot'
  const distance = 'distance' in scene ? scene.distance : 0
  const turn = between(ms, closing ? 320 : 60, 580)
  const course = smooth(turn)
  const direction = Math.sign(distance)
  return {
    clock: ms / 1000,
    form: smooth(closing ? between(ms, 370, 660) : between(ms, 0, 850)),
    release: smooth(between(opening, 0, 0.68)),
    door: closing && ms < SHUT_MS ? 1 - ease(between(ms, 40, SHUT_MS - 40)) : ease(between(opening, 0.2, 0.8)),
    track: 0.38 * distance * course,
    rush: distance ? (4 * turn * (1 - turn)) ** 2 : 0,
    direction,
    sweep: direction * (0.5 - course) * 0.93,
  }
}
