globalThis.window = { innerWidth: 1000, innerHeight: 800 }
globalThis.document = { documentElement: {} }
globalThis.getComputedStyle = () => ({ zoom: '1' })

const { verticalPlacement } = await import('./placement')
const field = (top) => ({ top, bottom: top + 32, left: 0, right: 200, width: 200, height: 32 })

globalThis.postMessage({
  fits: verticalPlacement(field(100), 300, 'below', 6),
  flipsUp: verticalPlacement(field(600), 300, 'below', 6),
  flipsDown: verticalPlacement(field(80), 300, 'above', 6),
  scrolls: verticalPlacement(field(400), 600, 'above', 6),
  capped: verticalPlacement(field(400), 600, 'below', 6, 280),
})
