import { beforeEach, expect, test } from 'bun:test'
import { fadeInFrom } from './useStreamReveal'

let reducedMotion
let effectsOff

beforeEach(() => {
  reducedMotion = false
  effectsOff = false
  globalThis.window = { matchMedia: () => ({ matches: reducedMotion }) }
  globalThis.document = { documentElement: { classList: { contains: () => effectsOff } } }
})

function reply(offsets) {
  const pieces = offsets.map((offset) => ({
    dataset: { reveal: String(offset) },
    delays: [],
    animate(_frames, options) {
      this.delays.push(options.delay)
    },
  }))
  return { pieces, querySelectorAll: () => pieces }
}

test('new pieces fade in a beat apart and settled ones are left alone', () => {
  const root = reply([0, 6, 12, 18])
  const lastStart = fadeInFrom(root, 12, 1000, 0)
  expect(root.pieces.map((piece) => piece.delays)).toEqual([[], [], [0], [24]])
  expect(lastStart).toBe(1024)
})

test('a redraw never fades a piece that was already shown', () => {
  const root = reply([0, 6, 12, 18])
  fadeInFrom(root, 0, 1000, 0)
  fadeInFrom(root, 24, 1010, 1072)
  expect(root.pieces.map((piece) => piece.delays.length)).toEqual([1, 1, 1, 1])
})

test('a burst keeps the rhythm of the words before it and never waits long', () => {
  const next = reply([30])
  expect(fadeInFrom(next, 30, 1010, 1072)).toBe(1096)
  expect(next.pieces[0].delays).toEqual([86])
  const burst = reply(Array.from({ length: 100 }, (_, index) => 100 + index))
  fadeInFrom(burst, 100, 2000, 0)
  expect(Math.max(...burst.pieces.flatMap((piece) => piece.delays))).toBe(800)
})

test('nothing fades when motion is reduced or effects are off', () => {
  reducedMotion = true
  const root = reply([0, 6])
  expect(fadeInFrom(root, 0, 1000, 0)).toBe(0)
  reducedMotion = false
  effectsOff = true
  fadeInFrom(root, 0, 1000, 0)
  expect(root.pieces.flatMap((piece) => piece.delays)).toEqual([])
})
