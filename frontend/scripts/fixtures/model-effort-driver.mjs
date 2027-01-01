// Walks the composer's picker with real mouse input: a saved level, a move to a
// model without it, and a saved level the catalog has stopped listing.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const open = (model, effort, agentEffort) => page(`openPicker(${JSON.stringify({ model, effort })}, '${agentEffort}')`)
  const click = async (target) => {
    const point = await page(target)
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point })
    window.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    window.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    return page('read()')
  }
  const inherited = await page("openPicker(null, 'medium')")
  const saved = await open('gemini-4-neon', 'xhigh', 'medium')
  const switched = await click('row("Gemini Carbon")')
  const chosen = await click('stop(2)')
  const dropped = await open('gemini-4-carbon', 'xhigh', 'medium')
  const unknown = await open('gemini-4-carbon', 'xhigh', '')
  const set = await click('stop(1)')
  const missing = await open('gemini-4-retired', 'high', 'medium')
  const replaced = await click('row("Gemini Neon")')
  const failed = await page("openPicker(null, '', 'Could not verify the Antigravity connection. Try again shortly.')")
  return { failed, inherited, saved, switched, chosen, dropped, unknown, set, missing, replaced }
}
