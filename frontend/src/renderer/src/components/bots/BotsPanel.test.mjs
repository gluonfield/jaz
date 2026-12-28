import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('a pinned bot opens only from its own tile while the faces around it move', async () => {
  expect(await offscreen('pinned-bots')).toEqual({
    seen: false,
    result: { strays: [], moving: true, opened: ['/bots/a', '/bots/b'] },
  })
}, 30_000)
