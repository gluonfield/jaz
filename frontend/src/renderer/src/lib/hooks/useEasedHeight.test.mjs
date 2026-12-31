import { expect, test } from 'bun:test'
import { springStep } from './useEasedHeight'

function glide(from, target, frameMs) {
  const heights = []
  let spring = { height: from, velocity: 0 }
  while (spring.height !== target && heights.length < 600) {
    spring = springStep(spring.height, spring.velocity, target, frameMs)
    heights.push(spring.height)
  }
  return heights
}

test('a new line glides in over a few frames, easing in and out, and lands exactly', () => {
  const heights = glide(100, 122.4, 1000 / 60)
  const steps = heights.map((height, index) => height - (heights[index - 1] ?? 100))
  expect(heights.at(-1)).toBe(122.4)
  expect(heights.length).toBeGreaterThan(8)
  expect(heights.length).toBeLessThan(30)
  expect(Math.min(...steps)).toBeGreaterThan(0)
  expect(Math.max(...steps)).toBeLessThan(5)
  expect(steps[0]).toBeLessThan(Math.max(...steps))
})

test('a line arriving mid-glide keeps the speed it has', () => {
  const first = springStep(100, 0, 122.4, 50)
  const retargeted = springStep(first.height, first.velocity, 144.8, 1000 / 60)
  expect(first.velocity).toBeGreaterThan(0)
  expect(retargeted.velocity).toBeGreaterThan(first.velocity)
  expect(retargeted.height - first.height).toBeGreaterThan(springStep(first.height, 0, 144.8, 1000 / 60).height - first.height)
})

test('folding work mid-growth immediately changes direction, even if the answer grows again', () => {
  const growing = springStep(100, 0, 400, 50)
  const folding = springStep(growing.height, growing.velocity, 90, 16)
  expect(folding.height).toBeLessThan(growing.height)
  expect(folding.height).toBeGreaterThan(90)
  const resumed = springStep(folding.height, folding.velocity, 300, 16)
  expect(resumed.height).toBeGreaterThan(folding.height)
})

test('a stalled frame lands on the target instead of past it', () => {
  expect(glide(100, 400, 500)).toEqual([400])
  expect(Math.max(...glide(100, 400, 120))).toBe(400)
})
