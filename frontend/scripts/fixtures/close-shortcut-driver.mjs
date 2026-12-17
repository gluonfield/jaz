import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

// Presses Command-W into the window through the app's own main-process
// routing, built beside the page, and reads what each press leaves. It stands
// in for the preload: the page answers whether it used the shortcut, and the
// shortcut goes back when it did not. A close the window asks for is counted
// and held off.
export default async function drive(window) {
  const contents = window.webContents
  const page = (script) => contents.executeJavaScript(script)
  const { attachCloseShortcut } = await import(pathToFileURL(join(process.argv[2], 'closeShortcut.mjs')).href)
  attachCloseShortcut(window)
  let closes = 0
  window.on('close', (event) => {
    event.preventDefault()
    closes += 1
  })
  let answered = Promise.resolve()
  contents.send = (channel) => {
    answered = page('window.closeShortcut()').then((used) => used || contents.ipc.emit(channel, {}))
  }
  const press = async () => {
    const before = await page('closing.left()')
    for (const type of ['keyDown', 'keyUp']) contents.sendInputEvent({ type, keyCode: 'W', modifiers: ['meta'] })
    await answered
    const after = await page(`closing.settle(${JSON.stringify(before)})`)
    return { from: before.showing, ...after, closes }
  }
  const opened = await page('closing.open()')
  await page('closing.dialog(true)')
  const dialog = await press()
  await page('closing.dialog(false)')
  const refused = await press()
  await page('closing.discard()')
  const discarded = await press()
  const tabs = []
  while ((await page('closing.left()')).tabs && tabs.length < opened.length) {
    const focus = await page('closing.focus()')
    tabs.push({ focus, ...await press() })
  }
  const emptied = await press()
  const closed = await press()
  await page('closing.overview()')
  const overview = await press()
  await page('closing.leave()')
  const away = (await press()).closes
  return { opened, dialog, refused, discarded, tabs, emptied, closed, overview, away }
}
