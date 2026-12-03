import { expect, test } from 'bun:test'

test('a panel opens where it fits, flips to the roomier side, and never outgrows the window or its cap', async () => {
  const worker = new globalThis.Worker(new globalThis.URL('./placement.worker.mjs', import.meta.url).href)
  try {
    const placed = await new Promise((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data)
      worker.onerror = reject
    })
    expect(placed.fits).toEqual({ side: 'below', maxHeight: 654, scrolls: false, top: 138, bottom: undefined })
    expect(placed.flipsUp).toEqual({ side: 'above', maxHeight: 586, scrolls: false, top: undefined, bottom: 206 })
    expect(placed.flipsDown).toEqual({ side: 'below', maxHeight: 674, scrolls: false, top: 118, bottom: undefined })
    expect(placed.scrolls).toEqual({ side: 'above', maxHeight: 386, scrolls: true, top: undefined, bottom: 406 })
    expect(placed.capped).toEqual({ side: 'below', maxHeight: 280, scrolls: true, top: 438, bottom: undefined })
  } finally {
    worker.terminate()
  }
})
