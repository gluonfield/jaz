import { beforeEach, expect, test } from 'bun:test'
import { fadeInFrom, revealedLength } from './useStreamReveal'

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

function steps(source, shown = 0) {
  const lengths = []
  while (shown < source.length) {
    shown = revealedLength(source, shown)
    lengths.push(shown)
  }
  return lengths
}

const WORDS = Array.from({ length: 120 }, (_, index) => `word${index}`).join(' ')

test('new pieces fade in as one sweep and settled ones are left alone', () => {
  const root = reply([0, 6, 12, 18])
  fadeInFrom(root, 12)
  expect(root.pieces.map((piece) => piece.delays)).toEqual([[], [], [0], [20]])
})

test('a redraw never fades a piece that was already shown', () => {
  const root = reply([0, 6, 12, 18])
  fadeInFrom(root, 0)
  fadeInFrom(root, 24)
  expect(root.pieces.map((piece) => piece.delays.length)).toEqual([1, 1, 1, 1])
})

test('nothing fades when motion is reduced or effects are off', () => {
  reducedMotion = true
  const root = reply([0, 6])
  fadeInFrom(root, 0)
  reducedMotion = false
  effectsOff = true
  fadeInFrom(root, 0)
  expect(root.pieces.flatMap((piece) => piece.delays)).toEqual([])
})

test('a burst is shown over many steps, fastest first, a whole word at a time', () => {
  const lengths = steps(WORDS)
  const sizes = lengths.map((length, index) => length - (lengths[index - 1] ?? 0))
  expect(lengths.length).toBeGreaterThan(15)
  expect(lengths.length).toBeLessThan(40)
  expect(sizes[0]).toBe(Math.max(...sizes))
  expect(sizes.at(-1)).toBeLessThan(sizes[0] / 4)
  expect(lengths.every((length) => length === WORDS.length || WORDS[length] === ' ')).toBe(true)
})

test('a trickle is shown as it arrives', () => {
  expect(revealedLength('The fair runs', 9)).toBe(13)
  expect(revealedLength('The fair ru', 9)).toBe(11)
})

test('text with no spaces still moves forward', () => {
  const unbroken = 'x'.repeat(400)
  const lengths = steps(unbroken)
  expect(lengths[0]).toBeGreaterThan(0)
  expect(lengths[0]).toBeLessThan(100)
  expect(lengths.at(-1)).toBe(400)
})
