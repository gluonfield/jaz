import { once } from 'node:events'

// Reads the tab strip as a person sees it, in the light and dark themes: the
// colour painted inside each tab against the panel around it, and which close
// buttons show, at rest, under a real pointer, and when Tab reaches one.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  await page('window.showTabs()')
  await page(`[...document.querySelectorAll('[role="tab"]')].forEach((tab) => {
    tab.parentElement.style.transition = 'none'
    tab.parentElement.querySelector('button[aria-label^="Close"]').style.transition = 'none'
  })`)
  const cdp = (method, params) => window.webContents.debugger.sendCommand(method, params)
  const point = (at) => cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at })
  const settled = () => page('new Promise(requestAnimationFrame).then(() => new Promise(requestAnimationFrame)).then(() => true)')
  const look = async () => {
    await settled()
    const strip = await page(`[...document.querySelectorAll('[role="tab"]')].map((tab) => {
      const box = tab.parentElement.getBoundingClientRect()
      const close = tab.parentElement.querySelector('button[aria-label^="Close"]')
      return { name: tab.textContent, x: Math.round(box.left), y: Math.round(box.top + box.height / 2), close: getComputedStyle(close).opacity }
    })`)
    const signal = globalThis.AbortSignal.timeout(15_000)
    let image
    for (let frame = 0; frame < 2; frame++) {
      const painted = once(window.webContents, 'paint', { signal })
      window.webContents.invalidate()
      image = (await painted)[2]
    }
    const scale = image.getSize().width / window.getContentSize()[0]
    const bitmap = image.toBitmap()
    const pixel = (x, y) => {
      const at = (Math.round(y * scale) * image.getSize().width + Math.round(x * scale)) * 4
      return [...bitmap.subarray(at, at + 3)]
    }
    return {
      ground: pixel(strip[0].x - 3, strip[0].y),
      fill: Object.fromEntries(strip.map((tab) => [tab.name, pixel(tab.x + 3, tab.y)])),
      closes: Object.fromEntries(strip.map((tab) => [tab.name, tab.close])),
      at: Object.fromEntries(strip.map((tab) => [tab.name, { x: tab.x + 30, y: tab.y }])),
    }
  }
  // How far apart two painted colours are, in steps of 255: 12 shows at a
  // glance and 6 is still plain to see.
  const apart = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])))
  const themes = {}
  const samples = {}
  for (const theme of ['light', 'dark']) {
    await page(`document.documentElement.classList.toggle('dark', ${theme === 'dark'}); true`)
    await point({ x: 5, y: 590 })
    const rest = await look()
    await point(rest.at['notes.txt'])
    const hover = await look()
    samples[theme] = { rest, hover }
    themes[theme] = {
      closes: rest.closes,
      active: apart(rest.fill['main.go'], rest.ground) >= 12,
      quiet: ['Plan.md', 'notes.txt'].map((name) => apart(rest.fill[name], rest.ground)),
      hovered: {
        close: hover.closes['notes.txt'],
        shows: apart(hover.fill['notes.txt'], hover.ground) >= 6,
        belowActive: apart(hover.fill['notes.txt'], hover.fill['main.go']) >= 6,
      },
    }
  }
  await point({ x: 5, y: 590 })
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
  for (const type of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await settled()
  const tabbed = await page('({ label: document.activeElement.getAttribute("aria-label"), opacity: getComputedStyle(document.activeElement).opacity })')
  return { themes, tabbed, samples }
}
