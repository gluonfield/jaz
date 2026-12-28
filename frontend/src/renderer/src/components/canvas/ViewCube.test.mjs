import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the cube tracks orbit, turns around a panned target at constant zoom and fits a narrow reader', async () => {
  expect(await offscreen('cad', null)).toEqual({
    seen: false,
    result: {
      dragged: 'Left',
      steady: true,
      views: [
        ['Top', 0, 5, 0],
        ['Bottom', 0, -5, 0],
        ['Front', 0, 0, 5],
        ['Back', 0, 0, -5],
        ['Left', -5, 0, 0],
        ['Right', 5, 0, 0],
      ],
      centered: true,
      fits: true,
    },
  })
}, 20_000)
