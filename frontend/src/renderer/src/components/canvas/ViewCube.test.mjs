import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the view cube follows orbit, picks faces, edges and corners at board zoom and ignores drags', async () => {
  expect(await offscreen('cad', null)).toEqual({
    seen: false,
    result: {
      fits: true,
      steady: true,
      views: [[0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0], [-1, 0, 0], [1, 0, 0]],
      missed: [],
      hoverRepaints: 3,
      edgePick: [1, 0, 1],
      dragged: [-1, 0, 0],
      cancelled: [1, 0, 0],
      panned: true,
      zoomed: true,
    },
  })
}, 20_000)
