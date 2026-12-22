import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('what a thread already holds is drawn in place, on opening it and while its agent works', async () => {
  expect(await offscreen('standing-content', undefined, {}, 59_000)).toEqual({
    seen: false,
    result: {
      thread: { opened: 1, again: 1, kept: 1, widget: { steps: true, kept: true } },
      chat: { opened: 1, again: 1, arrives: true },
      working: { missed: 1, image: 1, renewed: { places: 1, requests: 0, images: 1 }, reconnected: 1, pinned: true },
    },
  })
}, 60_000)
