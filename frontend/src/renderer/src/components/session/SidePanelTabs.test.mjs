import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the showing tab stands out on its panel, the others stay quiet until pointed at, and every close stays reachable', async () => {
  const actual = await offscreen('side-panel', 'side-panel-tabs', {}, 29_000)
  const theme = {
    closes: { 'Plan.md': '0', 'main.go': '1', 'notes.txt': '0' },
    active: true,
    quiet: [0, 0],
    hovered: { close: '1', shows: true, belowActive: true },
  }
  const { samples, ...result } = actual.result
  expect({ ...actual, result }, JSON.stringify(samples)).toEqual({
    seen: false,
    result: {
      themes: { light: theme, dark: theme },
      tabbed: { label: 'Close Plan.md', opacity: '1' },
    },
  })
}, 30_000)
