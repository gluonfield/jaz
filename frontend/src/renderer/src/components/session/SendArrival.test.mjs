import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

// The rows above a sent message start where they stood and rise steadily to
// the end of the thread over the course of the glide.
function expectGlide(path) {
  expect(Math.abs(path[0])).toBeLessThan(2)
  expect(path.filter((top, index) => top < path[index - 1] - 1)).toEqual([])
  expect(new Set(path).size).toBeGreaterThan(4)
}

test('a sent message comes in once while history stays still, in a thread and a bot chat', async () => {
  const { seen, result } = await offscreen('send-arrival', undefined, {}, 59_000)
  const still = { opened: 0, paged: 0, reopened: 0 }
  const settled = { sameRow: true, sameFile: true, row: 0, glides: 0, pinned: true }
  for (const { path, ...chat } of [result.moving.thread, result.moving.bot]) {
    expect(chat).toEqual({ ...still, sending: { entrance: [['opacity', 'transform']], glides: 1, pinned: true, file: true }, settled })
    expectGlide(path)
  }
  for (const chat of [result.reduced.thread, result.reduced.bot]) {
    expect(chat).toEqual({ ...still, sending: { entrance: [['opacity']], glides: 0, pinned: true, file: true }, settled, path: [] })
  }
  expect(seen).toBe(false)
}, 60_000)
