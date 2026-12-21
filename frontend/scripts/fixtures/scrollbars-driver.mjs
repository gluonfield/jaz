// Reads the bars at rest, while the person wheels the outer scroller, once it
// settles, and while the page scrolls it on its own, then an artifact page's
// and a canvas card's.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const rest = await page('window.bars()')
  const at = await page('window.centre()')
  await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: 80 })
  const wheeled = await page('window.wheeled()')
  const settled = await page('window.settled()')
  const appScrolled = await page('window.scrollByApp()')
  const artifacts = await page('window.artifacts()')
  return { rest, wheeled, settled, appScrolled, artifacts }
}
