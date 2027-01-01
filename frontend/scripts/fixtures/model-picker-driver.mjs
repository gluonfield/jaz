export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const frame = () => page('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  const search = async (value) => {
    await page(`document.querySelector('input').select()`)
    await window.webContents.insertText(value)
    await frame()
    return page(`Array.from(document.querySelectorAll('[role="group"]'), group => group.ariaLabel)`)
  }
  const off = await page(`renderPicker({
    default_model: 'first',
    models: [
      { group: 'OpenAI', value: 'first', label: 'First', reasoning: { status: 'ready' } },
      { group: 'Claude', value: 'second', label: 'Second', reasoning: { status: 'ready' } },
      { group: 'Antigravity / Gemini', value: 'other', label: 'Other', unavailable: 'Add a Gemini API key', reasoning: { status: 'ready' } },
      { group: 'Grok', value: 'third', label: 'Third', reasoning: { status: 'ready' } },
    ],
  }, 'other')`)
  await frame()
  const on = await page('toggleExperimental()')
  const groups = await page(`Array.from(document.querySelectorAll('[role="group"]'), group => group.ariaLabel)`)
  const gemini = await search('gemini')
  const disabledRows = await page(`document.querySelectorAll('[role="menuitemradio"]').length`)
  const unmatched = await search('missing')
  const provider = await search('GRAVITY')
  const model = await search('second')
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
  await frame()
  const selection = await page('selection()')
  const disabled = await page('toggleExperimental()')
  return { off, on, disabled, groups, gemini, disabledRows, unmatched, provider, model, selection }
}
