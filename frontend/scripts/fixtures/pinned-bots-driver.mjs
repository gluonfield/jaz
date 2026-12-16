// Samples the pinned bots' hit areas while their faces move, then clicks the
// first two faces with real mouse input.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const sample = await page('window.sample(1500)')
  const opened = []
  for (const index of [0, 1]) {
    const point = await page(`window.face(${index})`)
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point })
    window.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    window.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    opened.push(await page('window.path()'))
  }
  return { ...sample, opened }
}
