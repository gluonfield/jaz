// Hold the details face's button in its hover state without moving the pointer.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const send = (method, params) => window.webContents.debugger.sendCommand(method, params)
  await page('window.ready()')
  const { root } = await send('DOM.getDocument')
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '[aria-label="Change face"]' })
  await send('CSS.enable')
  await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
  return page('window.sweep()')
}
