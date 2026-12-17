// Sends in a thread and a bot chat with motion on, then again with the system
// asking for reduced motion.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const moving = await page('window.scenario()')
  await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  const reduced = await page('window.scenario()')
  return { moving, reduced }
}
