import { setTimeout as sleep } from 'node:timers/promises'

// Drives the launcher's destinations with real mouse and keyboard input: ⌘2
// and ⌘0 between a pinned bot and New task, ⌘2 left to an open model menu,
// clicks on a face, the ⋯ search
// closed by Escape and then used to pick a bot, a screenshot and a request
// sent to that bot, voice with a pinned bot, and Escape once the search is shut.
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
  const mouse = (type, x, y) => contents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 })
  const click = async (label) => {
    const { x, y } = await contents.executeJavaScript(`window.center(${JSON.stringify(label)})`)
    mouse('mouseDown', x, y)
    mouse('mouseUp', x, y)
  }
  const key = (keyCode, modifiers = []) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  const pick = ({ target, chip, model, focused }) => ({ target, chip: chip > 60 ? 'open' : chip, model, focused })

  const ready = await until((now) => now.faces.length === 4 && now.menu === 'false')

  key('2', ['meta'])
  const second = await until((now) => now.target === 'Jaz AGI' && now.chip > 60 && now.model === 'folded')
  key('0', ['meta'])
  const back = await until((now) => now.target === null && now.model === 'shown')

  key('Tab')
  key('Space')
  await until((now) => now.menu === 'true')
  key('2', ['meta'])
  await sleep(100)
  const modelMenu = await state()
  key('Escape')
  await until((now) => now.menu === 'false' && now.rows.length === 0)

  await click('Prime')
  const clicked = await until((now) => now.target === 'Prime' && now.chip > 60)
  await click('Prime')
  const unclicked = await until((now) => now.target === null)

  await click('More bots')
  const recent = await until((now) => now.focused === 'Find a bot' && now.rows.length > 0)
  key('Escape')
  const shut = await until((now) => now.rows.length === 0)
  await sleep(100)
  const kept = await state()

  await click('More bots')
  await until((now) => now.focused === 'Find a bot')
  contents.insertText('manu')
  const found = await until((now) => now.rows.length === 1)
  key('Enter')
  const chosen = await until((now) => now.target === 'Manufacturing Bot' && now.chip > 60)

  mouse('mouseDown', 60, 60)
  for (let step = 1; step <= 6; step++) mouse('mouseMove', 60 + step * 40, 60 + step * 25)
  mouse('mouseUp', 300, 210)
  await until((now) => now.tiles === 1)
  contents.insertText('Summarise what I captured')
  await sleep(50)
  key('Enter')
  const sent = await until((now) => now.opened.length === 1 && now.target === null)

  key('1', ['meta'])
  await until((now) => now.target === 'Prime')
  await click('Voice mode')
  const voice = await until((now) => now.opened.length === 2)

  key('Escape')
  const dismissed = await until((now) => now.hidden === 3)

  return {
    faces: ready.faces,
    shortcuts: { second: pick(second), back: pick(back), modelMenu: { target: modelMenu.target, menu: modelMenu.menu } },
    clicks: { on: pick(clicked), off: unclicked.target },
    search: {
      recent: recent.rows,
      escape: { rows: shut.rows.length, hidden: kept.hidden, focused: kept.focused },
      found: found.rows,
      chosen: { ...pick(chosen), faces: chosen.faces },
    },
    sent: { opened: sent.opened, posts: sent.posts, turn: { text: sent.turn?.text, attachments: sent.turn?.attachment_ids }, carried: sent.carried, hidden: sent.hidden, tiles: sent.tiles, faces: sent.faces },
    voice: { opened: voice.opened, posts: voice.posts.length, hidden: voice.hidden },
    escape: dismissed.hidden,
  }
}
