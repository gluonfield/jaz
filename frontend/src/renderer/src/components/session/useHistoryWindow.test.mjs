import { describe, expect, test } from 'bun:test'
import { captureReadingAnchor, computeAnchorDrift, shouldTriggerHistoryLoad } from './useHistoryWindow'

function fakeElement(top, bottom, connected = true) {
  let rect = { top, bottom }
  return {
    isConnected: connected,
    getBoundingClientRect: () => rect,
    moveTo(nextTop, nextBottom) {
      rect = { top: nextTop, bottom: nextBottom }
    },
  }
}

describe('useHistoryWindow scroll anchoring', () => {
  test('captureReadingAnchor picks the first visible non-sentinel item', () => {
    const viewport = {
      clientHeight: 500,
      scrollHeight: 2000,
      scrollTop: 400,
      getBoundingClientRect: () => ({ top: 100, bottom: 600 }),
    }
    const sentinel = fakeElement(0, 1)
    const above = fakeElement(-200, 90)
    const visible = fakeElement(110, 320)
    const below = fakeElement(340, 520)

    const anchor = captureReadingAnchor(viewport, { children: [sentinel, above, visible, below] }, sentinel)

    expect(anchor).toEqual({
      element: visible,
      isFirst: false,
      viewportTop: 10,
      viewportBottom: 220,
    })
  })

  test('computeAnchorDrift cancels prepend and above-viewport image growth without reacting to self growth', () => {
    const viewport = { getBoundingClientRect: () => ({ top: 100, bottom: 600 }) }
    const first = fakeElement(120, 260)
    const firstAnchor = captureReadingAnchor(
      { ...viewport, clientHeight: 500, scrollHeight: 1200, scrollTop: 100 },
      { children: [first] },
    )
    // Prepending removes an opening date label (40px shorter at top) and inserts 1200px above.
    first.moveTo(1360, 1460)
    expect(computeAnchorDrift(viewport, firstAnchor, 'prepend')).toBe(1200)

    const readerItem = fakeElement(140, 300)
    const readerAnchor = { element: readerItem, isFirst: false, viewportTop: 40, viewportBottom: 200 }
    // Delayed images above the viewport expand by +900px, pushing readerItem down.
    readerItem.moveTo(1040, 1200)
    expect(computeAnchorDrift(viewport, readerAnchor, 'resize')).toBe(900)

    // Expanding a disclosure inside readerItem itself grows its bottom but does not move its top.
    readerItem.moveTo(140, 620)
    expect(computeAnchorDrift(viewport, readerAnchor, 'resize')).toBe(0)
  })

  test('shouldTriggerHistoryLoad blocks eager upward loads while pinned at the bottom of a scrollable thread', () => {
    expect(shouldTriggerHistoryLoad({ clientHeight: 600, scrollHeight: 750, scrollTop: 150 })).toBe(false)
    expect(shouldTriggerHistoryLoad({ clientHeight: 600, scrollHeight: 1800, scrollTop: 180 })).toBe(true)
    expect(shouldTriggerHistoryLoad({ clientHeight: 600, scrollHeight: 1800, scrollTop: 320 })).toBe(false)
  })
})
