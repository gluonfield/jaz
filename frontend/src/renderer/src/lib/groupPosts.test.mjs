import { expect, test } from 'bun:test'
import { botChat } from './bots'
import { groupLog } from './groupPosts'

const group = { id: 'room', name: 'Team' }
const at = '2001-01-01T00:00:00Z'
const text = '[@Planner] check'
const post = (key, id) => ({
  after: 4,
  entry: { kind: 'user', key, at, text, attachments: [{ id }], delivery: { id: key, state: 'sending' } },
})

test('a group receipt claims just one matching send after its baseline and retains that row across paging', () => {
  const room = (seq, id) => ({
    seq, at, type: 'room_message', session_id: group.id,
    room_message: { speaker: 'user', text: '[@Planner](bot:p) check', attachments: [{ id }] },
  })
  const project = (...events) => botChat([], events, group, []).entries
  const posts = { pending: [post('first', 'a'), post('second', 'b')], saved: new Map() }
  const result = groupLog(project(room(4, 'a'), room(5, 'b')), posts)
  expect(result.entries.map((entry) => entry.key)).toEqual(['room:4', 'second', 'first'])
  expect(result.entries.map((entry) => entry.delivery?.state)).toEqual([undefined, undefined, 'sending'])
  const reloaded = groupLog(project(room(1, 'a'), room(4, 'a'), room(5, 'b'), room(6, 'a')), result.posts)
  expect(reloaded.entries.map((entry) => entry.key)).toEqual(['room:1', 'room:4', 'second', 'first'])
  expect(reloaded.entries.every((entry) => !entry.delivery)).toBe(true)
})
