export default async function drive(window) {
  const page = window.webContents
  const run = (code) => page.executeJavaScript(code)
  const measure = () => run('new Promise(resolve => requestAnimationFrame(() => resolve(window.measure())))')
  const mouse = (type, x, y, clickCount = 1) => page.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount })
  const doubleClick = async () => {
    for (const clicks of [1, 2]) {
      await mouse('mousePressed', 240, 170, clicks)
      await mouse('mouseReleased', 240, 170, clicks)
    }
    return measure()
  }
  await run('window.show(980, 22075)')
  await run('window.until("Tall image did not become scrollable", () => window.measure().overflow > 0)')
  const tall = await measure()
  await run('document.querySelector("img").parentElement.scrollTop = 1300')
  const scrolled = await measure()
  const actual = await doubleClick()
  const refit = await doubleClick()
  const pinch = await run(`[false, true, true].every(ctrlKey => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey, deltaY: -10, clientX: 240, clientY: 170 })
    document.querySelector('img').dispatchEvent(event)
    return event.defaultPrevented === ctrlKey
  })`)
  const zoomed = await measure()
  await mouse('mousePressed', 240, 170)
  await mouse('mouseMoved', 206, 134)
  await mouse('mouseReleased', 206, 134)
  const panned = await measure()
  await run('window.show(1200, 1600)')
  const portrait = await measure()
  return {
    tall: tall.width === tall.available && tall.overflow > 10000 && tall.scroll === 0,
    actual: actual.width,
    refit: refit.width === tall.width && Math.abs(refit.scroll - scrolled.scroll) < 2,
    pinch: pinch && Math.abs(zoomed.width / refit.width - Math.exp(0.2)) < 0.01 &&
      Math.abs((170 - zoomed.y) * refit.width / zoomed.width - (170 - refit.y)) < 2,
    pan: [zoomed.x - panned.x, zoomed.y - panned.y],
    portrait: portrait.width < portrait.available && portrait.overflow === 0 && portrait.height / portrait.width === 4 / 3,
  }
}
