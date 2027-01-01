export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const frame = () => page('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  const search = async (value) => {
    await page(`document.querySelector('input').select()`)
    await window.webContents.insertText(value)
    await frame()
    return page(`Array.from(document.querySelectorAll('[role="group"]'), group => group.ariaLabel)`)
  }
  const blocked = await page(`renderPicker({
    default_model: 'first',
    models: [
      { group: 'OpenAI', value: 'first', label: 'First', reasoning: { status: 'ready' } },
      { group: 'Claude', value: 'other', label: 'Other', unavailable: 'Sign in', reasoning: { status: 'ready' } },
      { group: 'Antigravity', value: 'second', label: 'Second', reasoning: { status: 'ready' } },
      { group: 'Grok', value: 'third', label: 'Third', reasoning: { status: 'ready' } },
    ],
  }, 'other')`)
  await frame()
  const groups = await page(`Array.from(document.querySelectorAll('[role="group"]'), group => group.ariaLabel)`)
  await search('claude')
  const disabledRows = await page(`document.querySelectorAll('[role="menuitemradio"]').length`)
  const unmatched = await search('missing')
  const provider = await search('GRAVITY')
  const model = await search('second')
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
  await frame()
  const selection = await page('selection()')
  return { blocked, groups, disabledRows, unmatched, provider, model, selection }
}
