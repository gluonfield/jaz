import { setTimeout as sleep } from 'node:timers/promises'

// Writes in each composer with real mouse and keyboard input: opens the thread's
// options, types a line, breaks it with Shift+Enter and sends it with Enter,
// hovers a quoted selection, fills a phone-width draft, writes a second line on
// New task, drops a screenshot into a bot chat, and turns effects off.
export default async function drive(window) {
  window.setContentSize(1000, 1700)
  const contents = window.webContents
  const page = (script) => contents.executeJavaScript(script)
  const layout = (surface) => page(`window.layout(${JSON.stringify(surface)})`)
  const click = async ({ x, y }) => {
    contents.sendInputEvent({ type: 'mouseMove', x, y })
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    await page('window.frame()')
  }
  // Enter types its line break through the char event a real key press sends.
  const key = (keyCode, modifiers = []) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (keyCode === 'Enter') contents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers })
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  // The card once its height has held still for a few frames.
  const settled = async (surface) => {
    let last = -1
    let still = 0
    for (let i = 0; i < 120 && still < 6; i++) {
      const [height] = await page(`window.heights(${JSON.stringify(surface)}, 1)`)
      still = height === last ? still + 1 : 0
      last = height
    }
    return layout(surface)
  }
  const write = async (surface, text) => {
    contents.insertText(text)
    await sleep(30)
  }

  await page('document.fonts.ready.then(() => window.frame())')
  const rest = { thread: await settled('thread'), bot: await settled('bot'), phone: await settled('phone'), home: await settled('home') }

  await click(await page(`window.point('thread', 'Composer options')`))
  await sleep(150)
  const menu = await page('window.menuItems()')
  key('Escape')
  await sleep(150)

  await click(await page(`window.draft('thread')`))
  await write('thread', 'Keep the thin bar')
  const line = await settled('thread')
  key('Enter', ['shift'])
  const opening = await page(`window.heights('thread', 24)`)
  await write('thread', 'and let it open downward')
  const wrapped = await settled('thread')
  key('Enter')
  const closing = await page(`window.heights('thread', 3)`)
  const closed = await settled('thread')

  contents.sendInputEvent({ type: 'mouseMove', ...(await page('window.chip()')) })
  await sleep(150)
  const { inside, beside, above } = await page('window.preview()')
  const pixel = async ({ x, y }) => [...(await window.webContents.capturePage({ x, y, width: 1, height: 1 })).toBitmap().subarray(0, 3)]
  const quote = { above, inside: await pixel(inside), beside: await pixel(beside) }

  await click(await page(`window.draft('phone')`))
  await write('phone', 'Check the dark sheet against my theme before I pick')
  const phone = await settled('phone')

  await click(await page(`window.draft('home')`))
  await write('home', 'Make the composers thin when idle')
  key('Enter', ['shift'])
  await write('home', 'and let them open downward')
  const home = await settled('home')

  await page(`window.attach('bot')`)
  await sleep(100)
  const attached = await settled('bot')

  await page('window.effects(false)')
  await sleep(400)
  const calm = { idle: (await layout('thread')).shadow, focused: (await layout('home')).shadow }

  return { rest, menu, line, opening, wrapped, closing, closed, quote, phone, home, attached, calm, sent: await page('window.sent()') }
}
