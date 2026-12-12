import { expect, test } from 'bun:test'
import { motion, SHUT_MS } from './motion.ts'

const switchTo = (distance) => ({ kind: 'switch', distance, tone: '#7090ff', name: 'Studio' })

test('the workspace can change behind an opaque field, even when the connection takes a long time', () => {
  const scene = switchTo(1)
  expect(motion(scene, 0, 0).door).toBe(1)
  for (const time of [SHUT_MS, 1500, 60_000]) {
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
  const forward = motion(switchTo(1), SHUT_MS, 0)
  const back = motion(switchTo(-1), SHUT_MS, 0)
  expect(forward.rush).toBeGreaterThan(0)
  expect(forward.track).toBeGreaterThan(0)
  expect(back.track).toBe(-forward.track)
  expect(back.sweep).toBe(-forward.sweep)
  expect(back.form).toBe(forward.form)
  expect(motion(switchTo(2), SHUT_MS, 0).track).toBe(2 * forward.track)
  expect(motion({ kind: 'launch' }, SHUT_MS, 0)).toMatchObject({ rush: 0, track: 0, door: 0 })
})
