import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('Atlas keeps headers and the camera stable through navigation and reader gestures', async () => {
  const { result, seen } = await offscreen('atlas', 'atlas', {}, 25_000)
  expect(seen).toBe(false)
  for (const [name, frames] of Object.entries(result)) {
    const visible = frames.filter((f) => f.width)
    if (visible[0].opacity > visible.at(-1).opacity) visible.reverse()
    expect(visible.some(({ opacity }) => opacity > 0 && opacity < 1)).toBe(true)
    for (const f of frames) {
      expect(f.layout).toEqual(frames[0].layout)
      expect(f.total).toBeCloseTo(1, 3)
      expect(f.path).toBeCloseTo(f.opacity, 3)
    }
    const low = visible.reduce((a, b) => (a.width < b.width ? a : b))
    const high = visible.reduce((a, b) => (a.width > b.width ? a : b))
    for (const [i, f] of visible.entries()) {
      const fraction = (f.width - low.width) / (high.width - low.width)
      expect(f.top).toBeCloseTo(low.top + fraction * (high.top - low.top), 1)
      if (i && name !== 'reversed') expect(f.width).toBeGreaterThanOrEqual(visible[i - 1].width - 0.01)
    }
  }
}, 30_000)
