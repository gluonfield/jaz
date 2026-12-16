import { setTimeout } from 'node:timers/promises'

// Holds the details face's button in its hover state, grown as under a
// pointer, then sweeps the faces' poses as fast as frames come. A real pointer
// resting on moving faces holds the window to 60 frames a second.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const send = (method, params) => window.webContents.debugger.sendCommand(method, params)
  window.webContents.setFrameRate(240)
  await page('window.ready()')
  const { root } = await send('DOM.getDocument')
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '[aria-label="Change face"]' })
  await send('CSS.enable')
  await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
  await setTimeout(300)
  return page('window.sweep()')
}
