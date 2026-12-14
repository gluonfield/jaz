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

const room = (seq, id) => ({
  seq, at, type: 'room_message', session_id: group.id,
  room_message: { speaker: 'user', text: '[@Planner](bot:p) check', attachments: [{ id }] },
})
const project = (...events) => botChat([], events, group, []).entries

test('a group receipt claims just one matching send after its baseline and retains that row across paging', () => {
  const posts = { pending: [post('first', 'a'), post('second', 'b')], saved: new Map() }
  const result = groupLog(project(room(4, 'a'), room(5, 'b')), posts)
  expect(result.entries.map((entry) => entry.key)).toEqual(['room:4', 'second', 'first'])
  expect(result.entries.map((entry) => entry.delivery?.state)).toEqual([undefined, undefined, 'sending'])
  const reloaded = groupLog(project(room(1, 'a'), room(4, 'a'), room(5, 'b'), room(6, 'a')), result.posts)
  expect(reloaded.entries.map((entry) => entry.key)).toEqual(['room:1', 'room:4', 'second', 'first'])
  expect(reloaded.entries.every((entry) => !entry.delivery)).toBe(true)
})

test('identical posts confirmed before paint keep their own local identities across overlapping receipts', () => {
  const posts = { pending: [post('one', 'a'), post('two', 'a')], saved: new Map() }
  const first = groupLog(project(room(5, 'a')), posts)
  expect(first.entries.map((entry) => [entry.localId, entry.eventSeq])).toEqual([['one', 5], ['two', undefined]])
  const both = groupLog(project(room(5, 'a'), room(6, 'a'), room(7, 'a')), first.posts)
  expect(both.entries.map((entry) => [entry.localId, entry.eventSeq])).toEqual([['one', 5], ['two', 6], [undefined, 7]])
})

test('a voice transcript cannot claim a room post with the same words', () => {
  const voice = { seq: 5, at, session_id: group.id, type: 'voice_message', voice: { role: 'user', call_id: 'call', id: 'speech', text, at } }
  const entry = { kind: 'user', key: 'post', text, at }
  const result = groupLog(project(voice), { pending: [{ after: 4, entry }], saved: new Map() })
  expect(result.entries.map((item) => item.key)).toEqual(['call:speech', 'post'])
})
