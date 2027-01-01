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
      missing: { message: 'Gemini 4 Retired is no longer listed. Choose an available model.', blocked: true },
      failed: { message: 'Could not verify the Antigravity connection. Try again shortly.', blocked: true },
      replaced: effort('High', 4, 2, 'gemini-4-neon high'),
    },
  })
}, 30_000)

test('experimental opt-in gates the saved Jaz pick and search only selects available models', async () => {
  const { result, seen } = await offscreen('model-effort', 'model-picker')
  expect(seen).toBe(false)
  expect(result.groups).toEqual(['OpenAI', 'Claude', 'Antigravity / Gemini', 'Grok'])
  expect(result.off).toEqual({
    agent: 'antigravity', tabs: ['Antigravity', 'Codex'], blocked: '',
    botAgents: ['antigravity', 'codex'], botModels: [],
  })
  expect(result.on).toEqual({
    agent: 'jaz', tabs: ['Antigravity', 'Codex', 'Jaz'], blocked: 'Add a Gemini API key',
    botAgents: ['antigravity', 'codex', 'jaz'], botModels: ['first', 'second', 'other', 'third'],
  })
  expect(result.disabled).toEqual(result.off)
  expect(result.disabledRows).toBe(0)
  expect(result.unmatched).toEqual([])
  expect(result.provider).toEqual(['Antigravity / Gemini'])
  expect(result.gemini).toEqual(['Antigravity / Gemini'])
  expect(result.model).toEqual(['Claude'])
  expect(result.selection).toMatchObject({ agent: 'jaz', model: 'second' })
}, 20000)
