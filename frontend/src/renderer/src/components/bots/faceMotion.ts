import type { BotMood } from '@/lib/bots'

// One animation clock for every live bot face on screen. Each frame works
// out a pose per face and writes it straight into its SVG, without rendering React.
// Faces off screen, in a hidden window or under reduced motion hold still.

export type EyeKind = 'open' | 'happy' | 'worried' | 'sleepy'

// Where a face's parts sit on its 100×100 grid. `morph` lists outlines drawn
// with the same commands, resting first, that a liquid act blends through.
export type FaceGeometry = { eyeLine: number; bottom: number; morph?: string[] }

// The eyes' centres; drawn right of centre, so the face glances aside.
const EYE_X = [47, 67] as const

// Faces this large follow the cursor.
const FOLLOW_SIZE = 40

export function eyePath(kind: EyeKind, cx: number, cy: number): string {
  if (kind === 'happy') {
    return `M${cx - 6} ${cy + 3}q6 -10 12 0`
  }
  if (kind === 'worried') {
    return cx < 57 ? `M${cx + 4} ${cy - 3}L${cx - 4} ${cy + 3}` : `M${cx - 4} ${cy - 3}L${cx + 4} ${cy + 3}`
  }
  if (kind === 'sleepy') {
    return `M${cx - 5} ${cy + 3}h10`
  }
  return `M${cx - 2} ${cy - 7}l4 14`
}

export function restingEyes(mood: BotMood): EyeKind {
  if (mood === 'failed') {
    return 'worried'
  }
  return mood === 'away' ? 'sleepy' : 'open'
}

// A pose in face units. Marks are the extras drawn around the body, keyed by
// their data-mark name; one left out of a pose hides.
type Mark = [x: number, y: number, opacity: number, scale?: number, turn?: number]

type Pose = {
  x: number
  y: number
  tilt: number
  sx: number
  sy: number
  lookX: number
  lookY: number
  open: number
  light: [number, number]
  eyes: EyeKind
  morph: number
  marks: Record<string, Mark>
}

function still(eyes: EyeKind): Pose {
  return { x: 0, y: 0, tilt: 0, sx: 1, sy: 1, lookX: 0, lookY: 0, open: 1, light: [0, 0], eyes, morph: 0, marks: {} }
}

type Clip = 'nod' | 'cheer'

const CLIP_LENGTH: Record<Clip, number> = { nod: 1.3, cheer: 2.4 }

const busy = (mood: BotMood) => mood === 'working' || mood === 'thinking'

// The move a change of mood plays once before the new mood settles: a nod as
// work starts, a happy hop as it finishes.
function clipFor(from: BotMood, to: BotMood): Clip | null {
  if (busy(to) && !busy(from)) {
    return 'nod'
  }
  return null
}

type LiveFace = {
  svg: SVGSVGElement
  body: SVGGElement
  eyes: SVGPathElement[]
  shapes: SVGPathElement[]
  highlight: SVGElement | null
  shade: SVGElement | null
  marks: SVGElement[]
  geometry: FaceGeometry
  follow: boolean
  nextBlink: number
  dirty: boolean
  mood: BotMood
  since: number
  clip: { name: Clip; start: number } | null
  visible: boolean
  // Where the face is on screen, measured at most every BOX_AGE ms while the
  // cursor moves, and the eased direction it looks toward the cursor.
  box: { rect: DOMRect; at: number } | null
  look: [number, number]
  drawn: EyeKind
  outline: string
  // Seconds into the busy show this face starts, so faces busy together differ.
  cue: number
}

// 0 outside [from, to], rising to 1 in its middle.
function bump(value: number, from: number, to: number): number {
  if (value < from || value > to) {
    return 0
  }
  return Math.sin((Math.PI * (value - from)) / (to - from))
}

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

// A busy face plays a show of acts, each a whole number of cycles that start
// and end at rest, so one hands over to the next without a jump. Body rows are
// [at, y, sx, sy, tilt] and look rows [at, x, y].
type Act = { length: number; body: Row[]; look: Row[]; effects?: (pose: Pose, at: number) => void }

const LIQUID: Act = {
  length: 2.4,
  body: [[0, 0, 1, 1, 0], [0.2, 0, 1, 1, -8], [0.4, 0, 1.06, 0.94, 0], [0.6, 0, 1, 1, 8], [0.8, -8, 0.96, 1.05, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [0.2, -8, 2], [0.4, 0, 7], [0.6, 8, 2], [0.8, 0, -6], [1, 0, 0]],
  effects: (pose, at) => {
    pose.morph = at
  },
}

// Where each spark pops from and how far it flies.
const SPARKS = [[66, 16, 12, -30], [44, 12, -20, -26], [80, 34, 30, -14]]
const SPARK: Row[] = [[0, 0, 0, 0.2, 0], [0.22, 0.45, 1, 1.15, 45], [0.7, 1, 1, 0.9, 90], [1, 1.2, 0, 0.2, 135]]

const BOUNCE: Act = {
  length: 1.8,
  body: [[0, 0, 1, 1, 0], [0.08, 0, 1.18, 0.82, 0], [0.2, -6, 0.88, 1.14, 0], [0.45, -34, 1, 1, 0], [0.68, -4, 0.92, 1.08, 0], [0.76, 0, 1.2, 0.8, 0], [0.88, 0, 1, 1, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [0.15, 0, 0], [0.35, 6, -7], [0.62, 6, -7], [0.85, 0, 0], [1, 0, 0]],
  effects: (pose, at) => {
    SPARKS.forEach(([x, y, dx, dy], index) => {
      const life = (at - 0.34 - 0.07 * index) / 0.5
      if (life >= 0 && life < 1) {
        const [travel, opacity, scale, turn] = frames(SPARK, life)
        pose.marks[`spark${index}`] = [x + dx * travel, y + dy * travel, opacity, scale, turn]
      }
    })
  },
}

const TINKER: Act = {
  length: 1.2,
  body: [[0, 0, 1, 1, 0], [0.08, 0, 1.26, 0.76, 0], [0.2, -24, 0.84, 1.2, 0], [0.3, 0, 1.24, 0.78, 0], [0.4, 0, 0.95, 1.06, 0], [0.5, 0, 1, 1, 0], [0.62, 0, 1, 1, 13], [0.74, 0, 1, 1, -5], [0.86, 0, 1, 1, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [0.02, -10, 0], [0.12, -10, 0], [0.14, 10, -3], [0.26, 10, -3], [0.28, -9, 5], [0.4, -9, 5], [0.42, 10, 5], [0.56, 10, 5], [0.58, 7, 5], [0.86, 7, 5], [1, 0, 0]],
  effects: (pose, at) => {
    const [opacity, scale] = frames([[0, 0, 0.3], [0.27, 0, 0.3], [0.32, 1, 1], [0.48, 0, 1.4], [1, 0, 1.4]], at)
    pose.marks.impact = [50, 84, opacity, scale]
  },
}

const SHIMMY: Act = {
  length: 2,
  body: [[0, 0, 1, 1, 0], [0.04, 0, 1.12, 1.12, -16], [0.09, 0, 1.12, 1.12, 14], [0.14, 0, 1.08, 1.08, -10], [0.19, 0, 1.04, 1.04, 7], [0.25, 0, 1, 1, -3], [0.34, 0, 1, 1, 0], [1, 0, 1, 1, 0]],
  look: [[0, 0, 0], [1, 0, 0]],
  effects: (pose, at) => {
    const [glint] = frames([[0, 0], [0.04, 0], [0.32, 210], [1, 210]], at)
    const [opacity, scale] = frames([[0, 0, 0.6], [0.06, 1, 0.95], [0.48, 0, 1.9], [1, 0, 1.9]], at)
    pose.marks.glint = [glint, 0, 0.7]
    pose.marks.halo = [50, 50, opacity, scale]
  },
}

const SHOW = [LIQUID, LIQUID, BOUNCE, BOUNCE, TINKER, TINKER, TINKER, SHIMMY, SHIMMY]
const SHOW_LENGTH = SHOW.reduce((sum, act) => sum + act.length, 0)

function cue(): number {
  return SHOW.slice(0, Math.floor(Math.random() * SHOW.length)).reduce((sum, act) => sum + act.length, 0)
}

function perform(pose: Pose, time: number) {
  let at = time % SHOW_LENGTH
  for (const act of SHOW) {
    if (at < act.length) {
      const progress = at / act.length
      const [y, sx, sy, tilt] = frames(act.body, progress)
      const [lookX, lookY] = frames(act.look, progress)
      Object.assign(pose, { y, sx, sy, tilt, lookX, lookY })
      act.effects?.(pose, progress)
      return
    }
    at -= act.length
  }
}

const NUMBER = /-?\d+(\.\d+)?/g

// Blends around closed outlines drawn with the same commands, `at` running
// from the first outline at 0 back to it at 1.
function blend(outlines: string[], at: number): string {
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

const BLINK_LENGTH = 0.18
const MOOD_LENGTH: Record<BotMood, number> = {
  idle: 0, away: 0, working: Infinity, thinking: Infinity, waiting: 1.9, failed: 0.6,
}

function moodPose(face: LiveFace, time: number): Pose {
  const local = time - face.since
  const pose = still(restingEyes(face.mood))
  pose.open -= 0.9 * bump(time, face.nextBlink, face.nextBlink + BLINK_LENGTH)
  if (busy(face.mood)) {
    perform(pose, local + face.cue)
  } else if (face.mood === 'waiting') {
    pose.lookX = -7
    pose.marks.ring = [50, 50, 0.55 * bump(local, 0, 1.9), 0.96 + 0.44 * Math.min(1, local / 1.9)]
  } else if (face.mood === 'failed') {
    pose.x = Math.sin(local * 42) * 3.5 * Math.max(0, 1 - local / 0.6)
    pose.y = 3
    pose.lookY = 2
  } else if (face.mood === 'idle') {
    const [x, y] = face.look
    pose.lookX = x * 6
    pose.lookY = y * 4
    pose.tilt = x * 5
    pose.light = [x * 12, y * 9]
  }
  return pose
}

function clipPose(clip: Clip, at: number): Pose {
  if (clip === 'nod') {
    const nod = still('open')
    nod.sy *= 1 - 0.07 * bump(at, 0, 0.16)
    nod.lookY = 4 * bump(at, 0.14, 0.5)
    nod.y = 2 * bump(at, 0.14, 0.5)
    nod.open = 1 + 0.3 * bump(at, 0.45, 1)
    return nod
  }
  const cheer = still('happy')
  cheer.sy = 1 - 0.09 * bump(at, 0, 0.14) - 0.09 * bump(at, 0.56, 0.7)
  cheer.sx = 1 + 0.06 * bump(at, 0, 0.14) + 0.06 * bump(at, 0.56, 0.7)
  cheer.y = -13 * bump(at, 0.14, 0.56)
  return cheer
}

function place(mark: SVGElement, [x, y, opacity, scale = 1, turn = 0]: Mark = [0, 0, 0]) {
  mark.setAttribute('transform', `translate(${x} ${y}) rotate(${turn}) scale(${scale})`)
  mark.setAttribute('opacity', String(opacity))
}

function apply(face: LiveFace, pose: Pose) {
  const { eyeLine, bottom } = face.geometry
  face.body.setAttribute(
    'transform',
    `translate(${pose.x} ${pose.y}) rotate(${pose.tilt} 50 ${bottom}) translate(50 ${bottom}) scale(${pose.sx} ${pose.sy}) translate(-50 ${-bottom})`,
  )
  const outline = face.geometry.morph ? blend(face.geometry.morph, pose.morph) : ''
  if (outline !== face.outline) {
    face.shapes.forEach((shape) => shape.setAttribute('d', outline))
    face.outline = outline
  }
  if (pose.eyes !== face.drawn) {
    face.eyes.forEach((eye, index) => eye.setAttribute('d', eyePath(pose.eyes, EYE_X[index], eyeLine)))
    face.drawn = pose.eyes
  }
  face.eyes.forEach((eye, index) => {
    const cx = EYE_X[index]
    eye.setAttribute(
      'transform',
      `translate(${cx + pose.lookX} ${eyeLine + pose.lookY}) scale(1 ${pose.open}) translate(${-cx} ${-eyeLine})`,
    )
  })
  face.highlight?.setAttribute('transform', `translate(${pose.light[0]} ${pose.light[1]})`)
  face.shade?.setAttribute('transform', `translate(${-pose.light[0] * 0.7} ${-pose.light[1] * 0.7})`)
  face.marks.forEach((mark) => place(mark, pose.marks[mark.dataset.mark ?? '']))
}

// Hands the face back as React last rendered it: React keeps each eye's and
// outline's resting path in data-rest, current for the shape and mood it now shows.
function rest(face: LiveFace) {
  for (const part of [face.body, ...face.eyes, face.highlight, face.shade, ...face.marks]) {
    part?.removeAttribute('transform')
  }
  for (const path of [...face.eyes, ...face.shapes]) {
    path.setAttribute('d', path.dataset.rest ?? '')
  }
  for (const mark of face.marks) {
    mark.setAttribute('opacity', '0')
  }
}

const faces = new Map<Element, LiveFace>()
const pointer = { x: 0, y: 0, at: -Infinity }
let frame = 0
let wake: ReturnType<typeof setTimeout> | undefined
let observer: IntersectionObserver | null = null

const BOX_AGE = 250

function onPointer(event: PointerEvent) {
  pointer.x = event.clientX
  pointer.y = event.clientY
  pointer.at = performance.now()
  schedule()
}

function onLeave(event: PointerEvent) {
  if (!event.relatedTarget) {
    pointer.at = -Infinity
    schedule()
  }
}

// Eases the cursor direction and resets it while the idle head turn plays.
function aim(face: LiveFace, now: number, following: boolean) {
  let target: [number, number] = [0, 0]
  if (following) {
    if (!face.box || now - face.box.at > BOX_AGE) {
      face.box = { rect: face.svg.getBoundingClientRect(), at: now }
    }
    const { rect } = face.box
    target = [
      Math.max(-1, Math.min(1, (pointer.x - rect.left - rect.width / 2) / 160)),
      Math.max(-1, Math.min(1, (pointer.y - rect.top - rect.height / 2) / 160)),
    ]
  }
  face.look = face.look.map((value, i) =>
    Math.abs(target[i] - value) < 0.01 ? target[i] : value + (target[i] - value) * 0.12
  ) as [number, number]
}

function follows(face: LiveFace, now: number): boolean {
  return face.mood === 'idle' && face.follow && now - pointer.at < 350
}

function moving(face: LiveFace, now: number): boolean {
  const time = now / 1000
  return face.dirty || face.clip !== null || time - face.since < MOOD_LENGTH[face.mood] ||
    time >= face.nextBlink || follows(face, now) || face.look.some(Boolean)
}

function tick(now: number) {
  frame = 0
  const time = now / 1000
  const shown = [...faces.values()].filter((face) => face.visible && moving(face, now))
  for (const face of shown) {
    aim(face, now, follows(face, now))
  }
  for (const face of shown) {
    const clip = face.clip
    const at = clip ? time - clip.start : 0
    if (clip && at >= CLIP_LENGTH[clip.name]) face.clip = null
    if (time >= face.nextBlink + BLINK_LENGTH) face.nextBlink = time + 3.4 + Math.random()
    apply(face, face.clip ? clipPose(face.clip.name, Math.max(0, at)) : moodPose(face, time))
    face.dirty = time - face.since < MOOD_LENGTH[face.mood] || (clip !== null && face.clip === null)
  }
  schedule()
}

function schedule() {
  clearTimeout(wake)
  wake = undefined
  const visible = document.hidden ? [] : [...faces.values()].filter((face) => face.visible)
  const now = performance.now()
  if (visible.some((face) => moving(face, now))) {
    if (!frame) frame = requestAnimationFrame(tick)
    return
  }
  cancelAnimationFrame(frame)
  frame = 0
  const blink = Math.min(...visible.map((face) => face.nextBlink))
  if (Number.isFinite(blink)) wake = setTimeout(schedule, Math.max(0, blink * 1000 - now))
}

function watch(face: LiveFace) {
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const seen = faces.get(entry.target)
      if (seen) {
        seen.visible = entry.isIntersecting
        seen.dirty = seen.visible
        seen.box = null
      }
    }
    schedule()
  })
  observer.observe(face.svg)
}

// Brings a face to life until stopped; the SVG marks its moving parts with
// data-face (body, eye, shape, highlight, shade) and its extras with data-mark.
export function liveFace(svg: SVGSVGElement, geometry: FaceGeometry, mood: BotMood, size: number) {
  const part = <T extends Element>(name: string) => svg.querySelector<T>(`[data-face="${name}"]`)
  const parts = <T extends Element>(name: string) => [...svg.querySelectorAll<T>(`[data-face="${name}"]`)]
  const face: LiveFace = {
    svg,
    body: part<SVGGElement>('body')!,
    eyes: parts<SVGPathElement>('eye'),
    shapes: parts<SVGPathElement>('shape'),
    highlight: part<SVGElement>('highlight'),
    shade: part<SVGElement>('shade'),
    marks: [...svg.querySelectorAll<SVGElement>('[data-mark]')],
    geometry,
    follow: size >= FOLLOW_SIZE,
    nextBlink: mood === 'away' ? Infinity : performance.now() / 1000 + 3.4 + Math.random(),
    dirty: true,
    mood,
    since: performance.now() / 1000,
    clip: null,
    visible: false,
    box: null,
    look: [0, 0],
    drawn: restingEyes(mood),
    outline: geometry.morph?.[0] ?? '',
    cue: cue(),
  }
  if (!faces.size) {
    window.addEventListener('pointermove', onPointer, { passive: true })
    document.addEventListener('pointerout', onLeave)
    document.addEventListener('visibilitychange', schedule)
  }
  faces.set(svg, face)
  watch(face)
  return {
    setMood(next: BotMood) {
      if (next === face.mood) {
        return
      }
      const now = performance.now() / 1000
      const clip = clipFor(face.mood, next)
      face.clip = clip ? { name: clip, start: now } : null
      face.mood = next
      face.since = now + (clip ? CLIP_LENGTH[clip] : 0)
      face.nextBlink = next === 'away' ? Infinity : now + 3.4 + Math.random()
      face.dirty = true
      schedule()
    },
    celebrate() {
      const now = performance.now() / 1000
      face.clip = { name: 'cheer', start: now }
      face.since = now + CLIP_LENGTH.cheer
      schedule()
    },
    stop() {
      faces.delete(svg)
      observer?.unobserve(svg)
      rest(face)
      if (!faces.size) {
        window.removeEventListener('pointermove', onPointer)
        document.removeEventListener('pointerout', onLeave)
        document.removeEventListener('visibilitychange', schedule)
      }
      schedule()
    },
  }
}
