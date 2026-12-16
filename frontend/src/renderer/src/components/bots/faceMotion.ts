import { blend, type Mark, type MarkName, showCue, showPose, type ShowPose } from '@/components/bots/faceShow'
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

// A pose in face units: the show's, plus what only moods and clips move.
type Pose = ShowPose & { x: number; open: number; light: [number, number]; eyes: EyeKind }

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
  // Where the face is on screen, measured at most every BOX_AGE ms while the
  // cursor moves, and the eased direction it looks toward the cursor.
  box: { rect: DOMRect; at: number } | null
  look: [number, number]
  drawn: EyeKind
  outline: string
  cue: number
}

// 0 outside [from, to], rising to 1 in its middle.
function bump(value: number, from: number, to: number): number {
  if (value < from || value > to) {
    return 0
  }
  return Math.sin((Math.PI * (value - from)) / (to - from))
}

const BLINK_LENGTH = 0.18
const MOOD_LENGTH: Record<BotMood, number> = {
  idle: 0, away: 0, working: Infinity, thinking: Infinity, waiting: 1.9, failed: 0.6,
}

// A frame is stamped when it began, which can be before the mood did.
function moodPose(face: LiveFace, time: number): Pose {
  const local = Math.max(0, time - face.since)
  const pose = still(restingEyes(face.mood))
  pose.open -= 0.9 * bump(time, face.nextBlink, face.nextBlink + BLINK_LENGTH)
  if (busy(face.mood)) {
    Object.assign(pose, showPose(local + face.cue))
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
  face.marks.forEach((mark) => place(mark, pose.marks[mark.dataset.mark as MarkName]))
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
const onScreen = new Set<LiveFace>()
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
  if (document.hidden) return
  const time = now / 1000
  const shown = [...onScreen].filter((face) => moving(face, now))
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
  const now = performance.now()
  let blink = Infinity
  if (!document.hidden) {
    for (const face of onScreen) {
      if (moving(face, now)) {
        if (!frame) frame = requestAnimationFrame(tick)
        return
      }
      blink = Math.min(blink, face.nextBlink)
    }
  }
  cancelAnimationFrame(frame)
  frame = 0
  if (Number.isFinite(blink)) wake = setTimeout(schedule, Math.max(0, blink * 1000 - now))
}

function watch(face: LiveFace) {
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const seen = faces.get(entry.target)
      if (!seen) continue
      if (entry.intersectionRatio >= 0.001) onScreen.add(seen)
      else onScreen.delete(seen)
      seen.dirty = true
      seen.box = null
    }
    schedule()
  }, { threshold: 0.001 })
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
    box: null,
    look: [0, 0],
    drawn: restingEyes(mood),
    outline: geometry.morph?.[0] ?? '',
    cue: showCue(),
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
      onScreen.delete(face)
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
