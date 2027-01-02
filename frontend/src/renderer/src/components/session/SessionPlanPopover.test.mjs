import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('plans and live subagents open independently in a hidden Local and Cloud thread', async () => {
  expect(await offscreen('session-plan', 'session-plan', {}, 30_000)).toEqual({ seen: false, result: true })
}, 32_000)
