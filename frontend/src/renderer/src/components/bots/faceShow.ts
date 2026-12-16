// The show a busy bot face plays: a loop of acts in face units, written into
// the SVG by the face clock in faceMotion. Hops rise up to 40 units above the
// face; beside it nothing passes about 25, the room a pinned tile keeps at the
// Bots panel's edge.

// An extra drawn around the body, named by its data-mark; one left out of a
// pose hides.
export type MarkName = 'ring' | 'halo' | 'glint' | 'impact' | `spark${number}`
export type Mark = [x: number, y: number, opacity: number, scale?: number, turn?: number]
export type Marks = Partial<Record<MarkName, Mark>>

// `morph` runs once around the shape's liquid outlines, from rest at 0 back to
// rest at 1.
export type ShowPose = { y: number; sx: number; sy: number; tilt: number; lookX: number; lookY: number; morph: number; marks: Marks }

const ease = (t: number) => t * t * (3 - 2 * t)

type Row = number[]

// Eases between rows of [at, ...values], their `at` running from 0 to 1.
function frames(rows: Row[], at: number): number[] {
  const next = rows.findIndex((row) => row[0] > at)
  const from = rows[next - 1]
  const to = rows[next]
  const t = ease((at - from[0]) / (to[0] - from[0]))
  return from.slice(1).map((value, i) => value + (to[i + 1] - value) * t)
}

// Each act is a whole number of cycles that start and end at rest, so one
// hands over to the next without a jump. Body rows are [at, y, sx, sy, tilt]
// and look rows [at, x, y].
type Act = { length: number; body: Row[]; look: Row[]; effects?: (at: number) => Partial<ShowPose> }

const LIQUID: Act = {
  length: 2.4,
  body: [[0, 0, 1, 1, 0], [0.2, 0, 1, 1, -8], [0.4, 0, 1.06, 0.94, 0], [0.6, 0, 1, 1, 8], [0.8, -8, 0.96, 1.05, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [0.2, -8, 2], [0.4, 0, 7], [0.6, 8, 2], [0.8, 0, -6], [1, 0, 0]],
  effects: (at) => ({ morph: at }),
}

// Where each spark pops from and how far it flies.
const SPARKS = [[66, 16, 12, -30], [44, 12, -20, -26], [80, 34, 30, -14]]
const SPARK: Row[] = [[0, 0, 0, 0.2, 0], [0.22, 0.45, 1, 1.15, 45], [0.7, 1, 1, 0.9, 90], [1, 1.2, 0, 0.2, 135]]

const BOUNCE: Act = {
  length: 1.8,
  body: [[0, 0, 1, 1, 0], [0.08, 0, 1.18, 0.82, 0], [0.2, -6, 0.88, 1.14, 0], [0.45, -34, 1, 1, 0], [0.68, -4, 0.92, 1.08, 0], [0.76, 0, 1.2, 0.8, 0], [0.88, 0, 1, 1, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [0.15, 0, 0], [0.35, 6, -7], [0.62, 6, -7], [0.85, 0, 0], [1, 0, 0]],
  effects: (at) => {
    const marks: Marks = {}
    SPARKS.forEach(([x, y, dx, dy], index) => {
      const life = (at - 0.34 - 0.07 * index) / 0.5
      if (life >= 0 && life < 1) {
        const [travel, opacity, scale, turn] = frames(SPARK, life)
        marks[`spark${index}`] = [x + dx * travel, y + dy * travel, opacity, scale, turn]
      }
    })
    return { marks }
  },
}

const TINKER: Act = {
  length: 1.2,
  body: [[0, 0, 1, 1, 0], [0.08, 0, 1.26, 0.76, 0], [0.2, -24, 0.84, 1.2, 0], [0.3, 0, 1.24, 0.78, 0], [0.4, 0, 0.95, 1.06, 0], [0.5, 0, 1, 1, 0], [0.62, 0, 1, 1, 13], [0.74, 0, 1, 1, -5], [0.86, 0, 1, 1, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [0.02, -10, 0], [0.12, -10, 0], [0.14, 10, -3], [0.26, 10, -3], [0.28, -9, 5], [0.4, -9, 5], [0.42, 10, 5], [0.56, 10, 5], [0.58, 7, 5], [0.86, 7, 5], [1, 0, 0]],
  effects: (at) => {
    const [opacity, scale] = frames([[0, 0, 0.3], [0.27, 0, 0.3], [0.32, 1, 1], [0.48, 0, 1.15], [1, 0, 1.15]], at)
    return { marks: { impact: [50, 84, opacity, scale] } }
  },
}

const SHIMMY: Act = {
  length: 2,
  body: [[0, 0, 1, 1, 0], [0.04, 0, 1.12, 1.12, -16], [0.09, 0, 1.12, 1.12, 14], [0.14, 0, 1.08, 1.08, -10], [0.19, 0, 1.04, 1.04, 7], [0.25, 0, 1, 1, -3], [0.34, 0, 1, 1, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [1, 0, 0]],
  effects: (at) => {
    const [glint] = frames([[0, 0], [0.04, 0], [0.32, 210], [1, 210]], at)
    const [opacity, scale] = frames([[0, 0, 0.6], [0.06, 1, 0.95], [0.48, 0, 1.5], [1, 0, 1.5]], at)
    return { marks: { glint: [glint, 0, 0.7], halo: [50, 50, opacity, scale] } }
  },
}

const SHOW = [LIQUID, LIQUID, BOUNCE, BOUNCE, TINKER, TINKER, TINKER, SHIMMY, SHIMMY]
const SHOW_LENGTH = SHOW.reduce((sum, act) => sum + act.length, 0)

// Seconds into the show at a random act boundary, so faces busy together differ.
export function showCue(): number {
  return SHOW.slice(0, Math.floor(Math.random() * SHOW.length)).reduce((sum, act) => sum + act.length, 0)
}

function actPose(act: Act, at: number): ShowPose {
  const [y, sx, sy, tilt] = frames(act.body, at)
  const [lookX, lookY] = frames(act.look, at)
  return { y, sx, sy, tilt, lookX, lookY, morph: 0, marks: {}, ...act.effects?.(at) }
}

export function showPose(time: number): ShowPose {
  let at = time % SHOW_LENGTH
  for (const act of SHOW) {
    if (at < act.length) {
      return actPose(act, at / act.length)
    }
    at -= act.length
  }
  return actPose(SHOW[0], 0)
}

const NUMBER = /-?\d+(\.\d+)?/g

// Blends around closed outlines drawn with the same commands, `at` running
// from the first outline at 0 back to it at 1.
export function blend(outlines: string[], at: number): string {
  if (!at) {
    return outlines[0]
  }
  const step = at * outlines.length
  const index = Math.floor(step)
  const to = outlines[(index + 1) % outlines.length].match(NUMBER)!.map(Number)
  const t = ease(step - index)
  let i = -1
  return outlines[index].replace(NUMBER, (value) => {
    i += 1
    return (Number(value) + (to[i] - Number(value)) * t).toFixed(1)
  })
}
