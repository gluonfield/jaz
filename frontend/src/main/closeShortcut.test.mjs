import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { attachCloseShortcut } from './closeShortcut'
import { CLOSE_SHORTCUT_CHANNEL } from '../shared/closeShortcut'

test('Command-W in the window page or one of its browser tabs goes to the page, and closes the window only when the page sends it back', () => {
  const sent = []
  const page = Object.assign(new EventEmitter(), { ipc: new EventEmitter(), send: (channel) => sent.push(channel) })
  let closed = 0
  attachCloseShortcut({ webContents: page, close: () => { closed += 1 } })
  const tab = new EventEmitter()
  page.emit('did-attach-webview', {}, tab)
  const input = { type: 'keyDown', key: 'w', meta: true, control: false, alt: false, shift: false, isAutoRepeat: false }
  const press = (contents, changes = {}) => {
    let prevented = false
    contents.emit('before-input-event', { preventDefault: () => { prevented = true } }, { ...input, ...changes })
    return prevented
  }
  for (const changes of [{ type: 'keyUp' }, { key: 'x' }, { meta: false }, { control: true }, { alt: true }, { shift: true }, { isAutoRepeat: true }]) {
    expect([press(page, changes), press(tab, changes)]).toEqual([false, false])
  }
  expect(sent).toEqual([])
  expect([press(page), press(tab, { key: 'W' })]).toEqual([true, true])
  expect(sent).toEqual([CLOSE_SHORTCUT_CHANNEL, CLOSE_SHORTCUT_CHANNEL])
  expect(closed).toBe(0)
  page.ipc.emit(CLOSE_SHORTCUT_CHANNEL)
  expect(closed).toBe(1)
})
