import { expect, test } from 'bun:test'
import { offscreen } from '../../../../scripts/fixtures/offscreen.mjs'

test('the launcher keeps its frosted glass under the card, captures a dragged region, sends it, keeps focus in its menu, and Escape stops dictation or else dismisses it from any control but an open menu', async () => {
  expect(await offscreen('launcher')).toEqual({
    seen: false,
    result: {
      glass: { x: 120, width: 560, bottom: 528, follows: true },
      click: 1,
      drag: { tiles: 1, hidden: 1, grew: true, follows: true },
      effects: { off: null, on: true },
      sent: { opened: ['/sessions/s1'], carried: true, hidden: 2, tiles: 0 },
      picker: true,
      fromPicker: 3,
      slider: { focused: 'Reasoning effort', menu: 'true' },
      fromMenu: { menu: 'false', hidden: 3 },
      dictation: { cancels: 1, hidden: 3, emptyHeightMatchesResting: true, controlsInsideCard: true, previewAboveControls: true, scrollable: true, buttonSize: 32 },
    },
  })
}, 30_000)
