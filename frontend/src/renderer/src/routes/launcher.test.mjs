import { expect, test } from 'bun:test'
import { offscreen } from '../../../../scripts/fixtures/offscreen.mjs'

test('the launcher keeps its frosted glass under the card, captures a dragged region, sends it, keeps focus in its menu, and Escape stops dictation or else dismisses it from any control but an open menu', async () => {
  expect(await offscreen('launcher')).toEqual({
    seen: false,
    result: {
      glass: { x: 120, width: 560, bottom: 528, follows: true },
      click: 1,
      drag: { tiles: 1, hidden: 1, grew: true, follows: true },
      effects: { off: null, on: true },
      sent: { opened: ['/sessions/s1'], carried: true, hidden: 2, tiles: 0 },
      picker: true,
      fromPicker: 3,
      slider: { focused: 'Reasoning effort', menu: 'true' },
      fromMenu: { menu: 'false', hidden: 3 },
      dictation: { cancels: 1, hidden: 3 },
    },
  })
}, 30_000)

test('the launcher sends straight to a bot: pinned faces beside the model answer ⌘0–4 and clicks, the chosen one opens into a chip as the model folds to its logo, ⋯ finds the rest and Escape shuts that search before the launcher, and the request, its screenshot and voice go to the bot, which opens in place of a new task', async () => {
  const focused = 'TEXTAREA'
  const faces = ['Prime', 'Jaz AGI', 'Ideas Exploring', 'Thompson Problem']
  expect(await offscreen('launcher', 'launcher-bots', {}, 29_000)).toEqual({
    seen: false,
    result: {
      faces,
      shortcuts: {
        second: { target: 'Jaz AGI', chip: 'open', model: 'folded', focused },
        back: { target: null, chip: 0, model: 'shown', focused },
        modelMenu: { target: null, menu: 'true' },
      },
      clicks: { on: { target: 'Prime', chip: 'open', model: 'folded', focused }, off: null },
      search: {
        recent: ['Sync Bot', 'CAS soft', 'Manufacturing Bot'],
        escape: { rows: 0, hidden: 0, focused },
        found: ['Manufacturing Bot'],
        chosen: { target: 'Manufacturing Bot', chip: 'open', model: 'folded', focused, faces: [...faces, 'Manufacturing Bot'] },
      },
      sent: {
        opened: ['/bots/b6'],
        posts: ['POST /v1/sessions/b6/attachments', 'POST /v1/threads/b6/turns'],
        turn: { text: 'Summarise what I captured', attachments: ['a1'] },
        carried: true,
        hidden: 1,
        tiles: 0,
        faces,
      },
      voice: { opened: ['/bots/b6', '/bots/b1 in voice'], posts: 2, hidden: 2 },
      escape: 3,
    },
  })
}, 30_000)
