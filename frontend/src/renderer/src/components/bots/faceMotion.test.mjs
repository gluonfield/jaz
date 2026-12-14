import { expect, test } from 'bun:test'
import { liveFace } from './faceMotion.ts'

test('a visible face settles between blinks and keeps performing while busy until hidden', () => {
  const saved = {}
  let now = 0
  let nextId = 0
  let intersect
  const frames = new Map()
  const timers = new Map()
  const target = new EventTarget()
  Object.assign(target, { hidden: false })
  const part = { setAttribute() {}, removeAttribute() {}, dataset: { rest: '' } }
  const svg = { querySelector: () => part, querySelectorAll: () => [part, part] }
  const set = (callbacks, callback) => {
    const id = ++nextId
    callbacks.set(id, callback)
    return id
  }
  const advance = (callbacks, time) => {
    now = time
    const pending = [...callbacks.values()]
    callbacks.clear()
    pending.forEach((callback) => callback(now))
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
  const face = liveFace(svg, { eyeLine: 50, bottom: 95 }, 'idle', 32)
  try {
    intersect([{ target: svg, isIntersecting: true }])
    advance(frames, 10)
    expect(frames.size).toBe(0)
    expect(timers.size).toBe(1)
    advance(timers, 3410)
    expect(frames.size + timers.size).toBe(1)
    advance(timers, 4400)
    advance(frames, 4580)
    expect(frames.size).toBe(0)
    expect(timers.size).toBe(1)
    face.setMood('working')
    expect(frames.size).toBe(1)
    advance(frames, 7000)
    advance(frames, 60_000)
    expect(frames.size).toBe(1)
    target.hidden = true
    target.dispatchEvent(new Event('visibilitychange'))
    expect(frames.size + timers.size).toBe(0)
  } finally {
    face.stop()
    Object.assign(globalThis, saved)
  }
})
