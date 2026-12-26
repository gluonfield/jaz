import { setTimeout as sleep } from 'node:timers/promises'

// Drives the launcher with real mouse and keyboard input: a click and a drag
// on the screen around the card, a typed request sent with Enter, Escape from
// the model picker with its menu closed and open, a click on the menu's effort
// slider, and Escape while dictating. Along the way it reads where the launcher
// asked the native frosted glass to sit.
export default async function drive(window) {
  const contents = window.webContents
  const state = () => contents.executeJavaScript('window.state()')
  const until = async (check) => {
    for (let i = 0; i < 200; i++) {
      const now = await state()
      if (check(now)) return now
      await sleep(15)
    }
    return state()
  }
  const follows = (now) => JSON.stringify(now.glass) === JSON.stringify(now.box)
  const mouse = (type, x, y) => contents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 })
  const click = async (label) => {
    const { x, y } = await contents.executeJavaScript(`window.center(${JSON.stringify(label)})`)
    mouse('mouseDown', x, y)
    mouse('mouseUp', x, y)
  }
  const key = (keyCode) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode })
    contents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  const ready = await until((now) => now.menu === 'false' && follows(now))
  const glass = { x: ready.glass.x, width: ready.glass.width, bottom: ready.glass.y + ready.glass.height, follows: follows(ready) }

  mouse('mouseDown', 60, 60)
  mouse('mouseUp', 60, 60)
  const dismissed = await until((now) => now.hidden === 1)

  mouse('mouseDown', 60, 60)
  for (let step = 1; step <= 6; step++) mouse('mouseMove', 60 + step * 40, 60 + step * 25)
  mouse('mouseUp', 300, 210)
  const drag = await until((now) => now.tiles === 1 && follows(now))

  await contents.executeJavaScript('effects(false)')
  const opaque = await until((now) => now.glass === null)
  await contents.executeJavaScript('effects(true)')
  const frosted = await until(follows)

  contents.insertText('What is on this part of the screen?')
  await sleep(50)
  key('Enter')
  const sent = await until((now) => now.opened.length === 1 && now.tiles === 0)

  key('Tab')
  const picker = await until((now) => now.focused?.startsWith('Model:'))
  key('Escape')
  const fromPicker = await until((now) => now.hidden === 3)

  key('Space')
  await until((now) => now.menu === 'true')
  await click('Reasoning effort')
  await sleep(100)
  const slider = await state()
  key('Escape')
  await sleep(100)
  const fromMenu = await until((now) => now.menu === 'false')

  await click('Dictate')
  await until((now) => now.dictating)
  key('Escape')
  const dictation = await until((now) => !now.dictating)

  return {
    glass,
    click: dismissed.hidden,
    drag: { tiles: drag.tiles, hidden: drag.hidden, grew: drag.glass.height > ready.glass.height, follows: follows(drag) },
    effects: { off: opaque.glass, on: follows(frosted) },
    sent: { opened: sent.opened, carried: sent.carried, hidden: sent.hidden, tiles: sent.tiles },
    picker: picker.focused.startsWith('Model:'),
    fromPicker: fromPicker.hidden,
    slider: { focused: slider.focused, menu: slider.menu },
    fromMenu: { menu: fromMenu.menu, hidden: fromMenu.hidden },
    dictation: { cancels: dictation.cancels, hidden: dictation.hidden },
  }
}
