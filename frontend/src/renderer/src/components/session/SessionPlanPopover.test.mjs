import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the thread reveals current plan steps and dismisses the glass without a visible window', async () => {
  expect(await offscreen('session-plan', 'session-plan', {}, 30_000)).toEqual({ seen: false, result: true })
}, 32_000)
