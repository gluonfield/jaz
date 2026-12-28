import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('tall images fit width, keep the reading position through double-click and pinch, and pan by dragging', async () => {
  expect(await offscreen('image')).toEqual({
    seen: false,
    result: { tall: true, actual: 980, refit: true, pinch: true, pan: [34, 36], portrait: true },
  })
}, 20_000)
