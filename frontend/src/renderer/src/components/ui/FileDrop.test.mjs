import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('a file dragged anywhere over a chat lights the whole chat steadily, and only the region that takes the drop', async () => {
  expect(await offscreen('file-drop', undefined, {}, 29_000)).toEqual({
    seen: false,
    result: {
      effects: { sidebar: 'none', message: 'copy', nested: 'copy', outside: 'none', canvas: 'none' },
      overMessage: { '#chat': 'whole' },
      crossingMessages: 1,
      crossingIntoComposer: 1,
      overNested: { '#uploads': 'whole' },
      overSidebar: {},
      overCanvas: {},
      leftWindow: {},
      afterDrop: {},
      uploaded: [],
      entrance: { moving: true, reduced: false },
    },
  })
}, 30_000)
