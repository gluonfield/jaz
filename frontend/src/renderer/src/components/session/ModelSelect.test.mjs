import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the effort slider shows the level a thread starts at and never an effort the model lacks', async () => {
  const effort = (shown, stops, stop, starts) => ({ shown: `reasoning effort: ${shown}`, stops, stop, starts })
  expect(await offscreen('model-effort')).toEqual({
    seen: false,
    result: {
      saved: effort('Xhigh', 4, 3, 'gemini-4-neon xhigh'),
      switched: effort('Medium', 3, 1, 'gemini-4-carbon medium'),
      chosen: effort('High', 3, 2, 'gemini-4-carbon high'),
      fallback: effort('Medium', 3, 1, 'gemini-4-carbon medium'),
      unknown: effort('Default', 3, null, 'gemini-4-carbon none'),
      set: effort('Medium', 3, 1, 'gemini-4-carbon medium'),
      cleared: effort('Default', 3, null, 'gemini-4-carbon none'),
    },
  })
}, 30_000)
