import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('a connected machine without shares keeps the capsule and requests each permission before launch', async () => {
  const { result, seen } = await offscreen('machine-access')
  expect(seen).toBe(false)
  expect(result.blocked).toEqual({ height: 52, actionBelow: true, disabled: true, voiceDisabled: true })
  expect(result.steps).toEqual({ 'Use folder': 0, 'Allow folder': 0, 'Allow commands': 1 })
  expect(result.changes).toEqual([{ directory: '/work/checkout' }, { allow_exec: true }])
  expect(result.thread).toMatchObject({
    space_id: 'project',
    initial_message: { text: 'Start here' },
    executor_target: 'device:laptop',
    device_grant_id: 'work',
    device_cwd: '/work/checkout/src',
  })
  expect(result.locked).toBe(true)
}, 30_000)
