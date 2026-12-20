import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the effort slider shows the level a thread starts at and never an effort the model lacks', async () => {
  const effort = (shown, stops, stop, starts) => ({ shown: `reasoning effort: ${shown}`, stops, stop, starts })
  expect(await offscreen('model-effort')).toEqual({
    seen: false,
    result: {
      inherited: effort('High', 4, 2, 'gemini-4-neon-high high'),
      saved: effort('Xhigh', 4, 3, 'gemini-4-neon xhigh'),
      switched: effort('Medium', 3, 1, 'gemini-4-carbon medium'),
      chosen: effort('High', 3, 2, 'gemini-4-carbon high'),
      dropped: effort('Medium', 3, 1, 'gemini-4-carbon medium'),
      unknown: effort('Default', 3, null, 'gemini-4-carbon none'),
      set: effort('Medium', 3, 1, 'gemini-4-carbon medium'),
      missing: { message: 'Gemini 4 Retired is unavailable with the current sign-in. Choose another model or reconnect.', blocked: true },
      replaced: effort('High', 4, 2, 'gemini-4-neon high'),
    },
  })
}, 30_000)
