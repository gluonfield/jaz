import { expect, test } from 'bun:test'
import { liveFace } from './faceMotion.ts'

const part = { setAttribute() {}, removeAttribute() {}, dataset: { rest: '' } }
const svg = { querySelector: () => part, querySelectorAll: () => [part, part] }
// The face clock makes one observer for all faces, so its callback outlives a test.
let intersect

// Stands in for the page's clock, frames, timers and visibility; nothing fires
// until the test advances it.
function fakePage(start) {
  const saved = {}
  let now = start
  let nextId = 0
  const frames = new Map()
  const timers = new Map()
  const target = Object.assign(new EventTarget(), { hidden: false })
  const set = (callbacks, callback) => {
    const id = ++nextId
    callbacks.set(id, callback)
    return id
  }
  const globals = {
    window: target,
    document: target,
    performance: { now: () => now },
    IntersectionObserver: class {
      constructor(callback) {
        intersect = callback
      }
      observe() {}
      unobserve() {}
    },
    requestAnimationFrame: (callback) => set(frames, callback),
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (callback) => set(timers, callback),
    clearTimeout: (id) => timers.delete(id),
  }
  for (const key of Object.keys(globals)) saved[key] = globalThis[key]
  Object.assign(globalThis, globals)
  return {
    target,
    frames,
    timers,
    show: (intersectionRatio = 1) => intersect([{ target: svg, isIntersecting: true, intersectionRatio }]),
    advance(callbacks, time) {
      now = time
      const pending = [...callbacks.values()]
      callbacks.clear()
      pending.forEach((callback) => callback(now))
    },
    restore: () => Object.assign(globalThis, saved),
  }
}

test('a visible face settles between blinks and keeps performing while busy until hidden', () => {
  const page = fakePage(0)
  const face = liveFace(svg, { eyeLine: 50, bottom: 95 }, 'idle', 32)
  try {
    page.show()
    page.advance(page.frames, 10)
    expect(page.frames.size).toBe(0)
    expect(page.timers.size).toBe(1)
    page.advance(page.timers, 3410)
    expect(page.frames.size + page.timers.size).toBe(1)
    page.advance(page.timers, 4400)
    page.advance(page.frames, 4580)
    expect(page.frames.size).toBe(0)
    expect(page.timers.size).toBe(1)
    face.setMood('working')
    expect(page.frames.size).toBe(1)
    page.advance(page.frames, 7000)
    page.advance(page.frames, 60_000)
    expect(page.frames.size).toBe(1)
    page.show(0)
    expect(page.frames.size + page.timers.size).toBe(0)
    page.show(0.5)
    expect(page.frames.size).toBe(1)
    page.target.hidden = true
    page.target.dispatchEvent(new Event('visibilitychange'))
    expect(page.frames.size + page.timers.size).toBe(0)
    page.target.hidden = false
    page.target.dispatchEvent(new Event('visibilitychange'))
    expect(page.frames.size).toBe(1)
  } finally {
    face.stop()
    page.restore()
  }
  expect(page.frames.size + page.timers.size).toBe(0)
})

// A frame's timestamp is when the frame began, which can come before a face
// mounted during it.
test('a busy face keeps performing when its first frame began before the face did', () => {
  const page = fakePage(1000)
  const random = Math.random
  Math.random = () => 0
  const face = liveFace(svg, { eyeLine: 50, bottom: 95 }, 'working', 32)
  Math.random = random
  try {
    page.show()
    page.advance(page.frames, 995)
    expect(page.frames.size).toBe(1)
  } finally {
    face.stop()
    page.restore()
  }
})
