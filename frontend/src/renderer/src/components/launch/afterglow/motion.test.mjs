import { expect, test } from 'bun:test'
import { between, motion, timing } from './motion.ts'

const switchTo = (distance) => ({ kind: 'switch', distance, palette: 2, name: 'Studio' })
const { shut, named, open } = timing.switch

test('the flare crosses the centre as the name forms, then the letters scatter before the reveal', () => {
  const frame = (ms) => motion(switchTo(1), ms, between(ms, named, open))
  const crossing = frame(1140)
  expect(crossing.rush).toBeGreaterThan(0.95)
  expect(crossing.form).toBeCloseTo(0.5, 1)
  expect(frame(2200)).toMatchObject({ form: 1, release: 0, door: 0, rush: 0 })
  expect(frame(2600).release).toBeGreaterThan(0)
  expect(frame(2600).door).toBe(0)
  expect(frame(3240).door).toBeCloseTo(0.5, 1)
})

test('the workspace can change behind an opaque field, even when the connection takes a long time', () => {
  const scene = switchTo(1)
  expect(motion(scene, 0, 0).door).toBe(1)
  for (const time of [shut, 1500, 60_000]) {
    expect(motion(scene, time, 0).door).toBe(0)
  }
  const waiting = motion(scene, 60_000, 0)
  const opening = motion(scene, 60_000, 0.15)
  expect(waiting.form).toBe(1)
  expect(waiting.rush).toBe(0)
  expect(opening.release).toBeGreaterThan(waiting.release)
  expect(opening.door).toBe(0)
  expect(motion(scene, 61_000, 1)).toMatchObject({ door: 1, release: 1, track: waiting.track })
})

test('reversing the workspace order mirrors the current and the flare without reversing the letters', () => {
  const forward = motion(switchTo(1), shut, 0)
  const back = motion(switchTo(-1), shut, 0)
  expect(forward.rush).toBeGreaterThan(0)
  expect(forward.track).toBeGreaterThan(0)
  expect(back.track).toBe(-forward.track)
  expect(back.sweep).toBe(-forward.sweep)
  expect(back.form).toBe(forward.form)
  expect(motion(switchTo(2), shut, 0).track).toBe(2 * forward.track)
  expect(motion({ kind: 'launch' }, shut, 0)).toMatchObject({ rush: 0, track: 0, door: 0 })
})
