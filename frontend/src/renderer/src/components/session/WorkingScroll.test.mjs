import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('a pinned thread only ever rises while a command reports output under a streaming reply', async () => {
  expect(await offscreen('working-scroll')).toEqual({
    seen: false,
    result: {
      fell: [],
      rows: ['Run it', 'Ran commands', 'The build is running. It compiled. Now the tests.', 'Done: it passed.'],
      rose: true,
      pinned: true,
    },
  })
}, 60_000)
