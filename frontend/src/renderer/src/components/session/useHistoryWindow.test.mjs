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
  test('captureReadingAnchor picks the first visible item', () => {
    const viewport = {
      clientHeight: 500,
      scrollHeight: 2000,
      scrollTop: 400,
      getBoundingClientRect: () => ({ top: 100, bottom: 600 }),
    }
    const above = fakeElement(-200, 90)
    const visible = fakeElement(110, 320)
    const below = fakeElement(340, 520)

    const anchor = captureReadingAnchor(viewport, { children: [above, visible, below] })

    expect(anchor).toEqual({
      element: visible,
      isFirst: false,
      top: 410,
      bottom: 620,
    })
  })

  test('computeAnchorDrift cancels prepend and above-viewport image growth without reacting to self growth', () => {
    const viewport = { scrollTop: 100, getBoundingClientRect: () => ({ top: 100, bottom: 600 }) }
    const first = fakeElement(120, 260)
    const firstAnchor = captureReadingAnchor(viewport, { children: [first] })
    // The reader scrolls 100px while 1200px are inserted above and a 40px date label disappears.
    viewport.scrollTop = 0
    first.moveTo(1460, 1560)
    expect(computeAnchorDrift(viewport, firstAnchor, 'prepend')).toBe(1200)

    viewport.scrollTop = 100
    const readerItem = fakeElement(140, 300)
    const readerAnchor = { element: readerItem, isFirst: false, top: 140, bottom: 300 }
    // Delayed images above the viewport expand by +900px, pushing readerItem down.
    readerItem.moveTo(1040, 1200)
    expect(computeAnchorDrift(viewport, readerAnchor, 'resize')).toBe(900)

    // Expanding a disclosure inside readerItem itself grows its bottom but does not move its top.
    readerItem.moveTo(140, 620)
    expect(computeAnchorDrift(viewport, readerAnchor, 'resize')).toBe(0)
  })

  test('the top of a short page can also be near the bottom', () => {
    const viewport = { clientHeight: 600, scrollHeight: 660 }
    expect(shouldTriggerHistoryLoad({ ...viewport, scrollTop: 60 })).toBe(false)
    expect(shouldTriggerHistoryLoad({ ...viewport, scrollTop: 0 })).toBe(true)
  })

  test('shouldTriggerHistoryLoad blocks eager upward loads while pinned at the bottom of a scrollable thread', () => {
    expect(shouldTriggerHistoryLoad({ clientHeight: 600, scrollHeight: 750, scrollTop: 150 })).toBe(false)
    expect(shouldTriggerHistoryLoad({ clientHeight: 600, scrollHeight: 1800, scrollTop: 180 })).toBe(true)
    expect(shouldTriggerHistoryLoad({ clientHeight: 600, scrollHeight: 1800, scrollTop: 320 })).toBe(false)
  })
})
