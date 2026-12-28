import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('a pinned bot opens only from its own tile while the faces around it move', async () => {
  expect(await offscreen('pinned-bots')).toEqual({
    seen: false,
    result: { strays: [], moving: true, opened: ['/bots/a', '/bots/b'] },
  })
}, 30_000)

test('bot faces jump, cheer and ring without anything around them cutting a pose short', async () => {
  const whole = [0, 0, 0, 0]
  expect(await offscreen('bot-reach', undefined, {}, 29_000)).toEqual({
    seen: false,
    result: {
      cut: {
        '/bots/a': whole,
        '/bots/b': whole,
        '/bots/c': whole,
        '/bots/d': whole,
        '/bots/e': whole,
        '/bots/f': whole,
        '/bots/g': whole,
        details: whole,
      },
      still: [],
      scale: '1.03',
    },
  })
}, 30_000)
