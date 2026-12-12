export type Scene =
  | { kind: 'launch' }
  | { kind: 'connect'; name: string; distance: number }
  | { kind: 'switch'; name: string; distance: number; palette: number }
  | { kind: 'bot'; tone: string }

const RELEASE_AT = 0.62
const clip = (duration: number) => ({
  delay: 0,
  shut: 0,
  named: duration * RELEASE_AT,
  open: duration * (1 - RELEASE_AT),
})

const SWITCH_MS = 3800
export const timing = {
  launch: clip(3200),
  switch: { ...clip(SWITCH_MS), delay: SWITCH_MS * 0.045, shut: SWITCH_MS * 0.255 },
  connect: clip(SWITCH_MS),
  bot: { delay: 40, shut: 480, named: 1380, open: 620 },
}

export const between = (now: number, start: number, span: number) => Math.min(1, Math.max(0, (now - start) / span))
const smooth = (t: number) => t * t * (3 - 2 * t)
const ease = (t: number) => t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3

// The shutter is opaque while the workspace changes. Travel and letter formation
// can finish independently of the connection, leaving the particle field alive.
export function motion(scene: Scene, ms: number, opening: number) {
  const { delay, shut, named, open } = timing[scene.kind]
  const t = ms / (named + open)
  const out = opening * (1 - RELEASE_AT)
  const distance = 'distance' in scene ? scene.distance : 0
  const turn = shut ? between(t, 0.174, 0.25) : between(t, 0.058, 0.28)
  const course = smooth(turn)
  const direction = Math.sign(distance)
  const palette = scene.kind === 'switch' ? scene.palette : Number(distance > 0)
  return {
    land: palette * (1 - Math.exp(-ms * 0.0055)),
    form: smooth(shut ? between(t, 0.145, 0.305) : between(t, 0.005, 0.355)),
    release: smooth(between(out, 0, 0.245)),
    door: ms < shut ? 1 - ease(between(ms, delay, shut - delay)) : ease(between(out, 0.09, 0.285)),
    track: 0.38 * distance * course,
    rush: distance ? (4 * turn * (1 - turn)) ** 2 : 0,
    direction,
    sweep: direction * (0.5 - course) * 0.93,
  }
}
