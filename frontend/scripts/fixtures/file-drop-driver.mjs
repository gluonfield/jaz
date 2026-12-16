// Drags a file through the page, then watches the label arrive with and
// without the system's Reduce Motion.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const result = await page('window.scenario()')
  const moving = await page('window.entrance()')
  window.webContents.debugger.attach()
  await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  const reduced = await page('window.entrance()')
  return { ...result, entrance: { moving, reduced } }
}
