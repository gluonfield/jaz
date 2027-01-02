import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('full view covers the thread without rerendering it or reloading the file and restores a resized split', async () => {
  expect(await offscreen('side-panel-expand', undefined, {}, 30_000)).toEqual({
    seen: false,
    result: { hidden: true, fillsRow: true, exitText: 'Exit full view', exitFits: true, splitText: '', restored: true, reachable: true, rerenders: 0, loads: 1, mounted: true, widths: 2, chatWidths: 1 },
  })
}, 35_000)
