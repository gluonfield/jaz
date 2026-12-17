import { expect, test } from 'bun:test'
import { offscreen } from '../../../../scripts/fixtures/offscreen.mjs'

test('the launcher keeps its frosted glass under the card, captures a dragged region, sends it, and Escape dismisses it from any control but an open menu', async () => {
  expect(await offscreen('launcher')).toEqual({
    seen: false,
    result: {
      plate: { x: 120, width: 560, bottom: 528, follows: true },
      click: 1,
      drag: { tiles: 1, hidden: 1, grew: true, follows: true },
      effects: { off: null, on: true },
      sent: { opened: ['/sessions/s1'], carried: true, hidden: 2, tiles: 0 },
      picker: true,
      fromPicker: 3,
      fromMenu: { menu: 'false', hidden: 3 },
    },
  })
}, 30_000)
