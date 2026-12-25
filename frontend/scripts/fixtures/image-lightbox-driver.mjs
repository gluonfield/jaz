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
    const panel = document.querySelector('[role=dialog]:not([aria-label="Gallery"])')
    const image = panel.querySelector('img')
    await image.decode()
    const close = panel.querySelector('button').getBoundingClientRect()
    const picture = image.getBoundingClientRect()
    const caption = panel.querySelector('figcaption')?.getBoundingClientRect()
    return {
      fits: panel.offsetWidth === image.offsetWidth && panel.offsetHeight === image.offsetHeight,
      clear: close.top >= 0 && close.bottom <= picture.top && (caption ?? picture).bottom <= innerHeight,
      width: image.offsetWidth,
      height: image.offsetHeight,
      left: picture.left,
      x: picture.left + picture.width / 2,
      y: picture.top + picture.height / 2,
      text: panel.innerText,
    }
  })()`)
  const focused = () => run("document.activeElement.getAttribute('aria-label')")
  const inline = await open('Expand image: Plan')
  assert.ok(inline.fits && inline.clear)
  assert.deepEqual([inline.width, inline.height, inline.text], [240, 120, ''])
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 })
  assert.equal(await focused(), 'Close')
  await click(inline.x, inline.y)
  assert.equal(await run("document.querySelectorAll('[role=dialog]').length"), 2)
  await click(inline.left - 8, inline.y)
  assert.equal(await focused(), 'Expand image: Plan')

  await run('document.documentElement.style.zoom = 1.25')
  const scan = await open('Open scan.png')
  assert.ok(scan.fits && scan.clear && Math.abs(scan.width * 5 - scan.height) <= 2)
  assert.match(scan.text, /scan\.png\s+Uploading/)
  await run('window.finishUpload()')
  assert.match(await run("document.querySelector('figcaption').innerText"), /scan\.png\s+2 KB/)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  assert.equal(await focused(), 'Open scan.png')
  return true
}
