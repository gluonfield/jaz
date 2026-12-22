import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('a pinned thread only ever rises, and glides, while a command reports output under a streaming reply', async () => {
  expect(await offscreen('working-scroll', 'working-scroll', {}, 59_000)).toEqual({
    seen: false,
    result: {
      fell: [],
      leapt: [],
      rows: ['Run it', 'Ran commands', `The build is running.${' It compiled, one package after another.'.repeat(6)} Now the tests.`, 'Done: it passed.'],
      rose: true,
      pinned: true,
    },
  })
}, 60_000)
