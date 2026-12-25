import assert from 'node:assert/strict'

export default async function drive({ webContents }) {
  const run = (script) => webContents.executeJavaScript(script)
  const send = (command, params) => webContents.debugger.sendCommand(command, params)
  const click = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
  }
  const open = (label) => run(`(async () => {
    const trigger = document.querySelector('[aria-label="${label}"]')
    trigger.focus()
    trigger.click()
    await new Promise(requestAnimationFrame)
    const panel = document.querySelector('[role="dialog"]')
    const image = panel.querySelector('img')
    await image.decode()
    const close = panel.querySelector('button').getBoundingClientRect()
    return {
      fits: panel.offsetWidth === image.offsetWidth && panel.offsetHeight === image.offsetHeight,
      clear: close.top >= 0 && close.bottom <= image.getBoundingClientRect().top,
      width: image.offsetWidth,
      height: image.offsetHeight,
      text: panel.innerText,
    }
  })()`)
  const dismissed = () => run("document.querySelector('[role=dialog]') ? null : document.activeElement.getAttribute('aria-label')")
  const inline = await open('Expand image: Plan')
  assert.deepEqual(inline, { fits: true, clear: true, width: 240, height: 120, text: '' })
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 })
  assert.equal(await run("document.activeElement.getAttribute('aria-label')"), 'Close')
  await click(400, 300)
  assert.equal(await dismissed(), null)
  await click(260, 300)
  assert.equal(await dismissed(), 'Expand image: Plan')
  const scan = await open('Open scan.png')
  assert.ok(scan.fits && scan.clear && scan.height < 600 && Math.abs(scan.width * 5 - scan.height) <= 2)
  assert.match(scan.text, /scan\.png\s+2 KB/)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  assert.equal(await dismissed(), 'Open scan.png')
  return true
}
