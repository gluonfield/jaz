import { expect, test } from 'bun:test'

test('a panel opens where it fits, flips to the roomier side, and never outgrows the window', async () => {
  const worker = new globalThis.Worker(new globalThis.URL('./placement.worker.mjs', import.meta.url).href)
  try {
    const placed = await new Promise((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data)
      worker.onerror = reject
    })
    expect(placed.fits).toEqual({ side: 'below', maxHeight: 654, top: 138, bottom: undefined })
    expect(placed.flipsUp).toEqual({ side: 'above', maxHeight: 586, top: undefined, bottom: 206 })
    expect(placed.flipsDown).toEqual({ side: 'below', maxHeight: 674, top: 118, bottom: undefined })
    expect(placed.scrolls).toEqual({ side: 'above', maxHeight: 386, top: undefined, bottom: 406 })
  } finally {
    worker.terminate()
  }
})
