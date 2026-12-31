import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

// The rows above a new message start where they stood and rise steadily to
// the end of the thread over the course of the glide.
function expectGlide(path) {
  expect(Math.abs(path[0])).toBeLessThan(2)
  expect(path.filter((top, index) => top < path[index - 1] - 1)).toEqual([])
  expect(new Set(path).size).toBeGreaterThan(4)
}

function expectPinnedGrowth(frames) {
  expect(frames.at(-1)[1]).toBeLessThan(frames[0][1])
  expect(frames.every(([, , pinned]) => pinned)).toBe(true)
  expect(frames.filter(([scroll, top], i) => i && (scroll < frames[i - 1][0] || top > frames[i - 1][1]))).toEqual([])
}

test('live messages enter once while history stays still in threads and bot chats', async () => {
  const { seen, result } = await offscreen('send-arrival', undefined, {}, 59_000)
  expect(seen).toBe(false)
  const still = { opened: 0, paged: 0, reopened: 0 }
  const settled = { sameRow: true, sameFile: true, sameHeight: true, row: 0, glides: 0, pinned: true }
  for (const { path, ...chat } of [result.moving.thread, result.moving.bot]) {
    expect(chat).toEqual({ ...still, sending: { entrance: [['opacity', 'transform']], glides: 1, pinned: true, file: true }, settled })
    expectGlide(path)
  }
  for (const chat of [result.reduced.thread, result.reduced.bot]) {
    expect(chat).toEqual({ ...still, sending: { entrance: [['opacity']], glides: 0, pinned: true, file: true }, settled, path: [] })
  }
  const reading = { unchanged: true, glides: 0, repeated: 0 }
  for (const mode of [result.moving, result.reduced]) {
    const { fold } = mode
    expect(fold.at(-1)[0]).toBeLessThan(fold[0][0])
    expect(fold.every(([scroll, top, pinned], i) => pinned && top === fold[0][1] && (!i || scroll <= fold[i - 1][0]))).toBe(true)
    if (mode === result.moving) expect(new Set(fold.map(([scroll]) => scroll)).size).toBeGreaterThan(4)
    for (const { frames, replyFrame, replayed, kept, expanded, revealAll } of mode.refreshed) {
      expect(kept).toBe(true)
      expect(expanded).toBe(revealAll)
      expect(replayed).toBe(0)
      if (replyFrame) expect(frames.at(-1)).toEqual(frames[replyFrame])
      expectPinnedGrowth(frames)
    }
    for (const { still, live, send, file, connected } of mode.following) {
      expect(connected).toBe(true)
      expect(still.every(([scroll, top, pinned]) => pinned && scroll === still[0][0] && top === still[0][1])).toBe(true)
      for (const frames of [live, send, file]) expectPinnedGrowth(frames)
    }
    for (const log of [mode.local, mode.cloud]) {
      expect(log.reading).toEqual(reading)
      expect(log.stacked).toEqual({ glides: log.glides, entrance: log.entrance, pinned: true })
    }
    for (const log of [mode.local, mode.cloud, mode.room]) expect(log.replay).toBe(0)
    for (const { path, opacity, entrance, glides, pinned } of [mode.local, mode.cloud, mode.room, mode.room.botReply]) {
      expect(pinned).toBe(true)
      if (mode === result.reduced) {
        expect({ glides, entrance }).toEqual({ glides: 0, entrance: [] })
        continue
      }
      expect({ glides, entrance }).toEqual({ glides: 1, entrance: [['opacity', 'transform']] })
      expectGlide(path)
      expect(opacity[0]).toBeLessThan(0.1)
      expect(opacity[3]).toBeGreaterThan(0)
      expect(opacity[3]).toBeLessThan(1)
      expect(opacity.at(-1)).toBe(1)
    }
  }
}, 60_000)
