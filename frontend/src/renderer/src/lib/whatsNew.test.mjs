import { expect, test } from 'bun:test'
import { dismissNotes, notesUnseen } from './whatsNew'

function storage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
}

test('a fresh install is not shown the notes it starts from, then sees the next release', () => {
  const device = storage()
  expect(notesUnseen(device, ['Threads can be shared.'])).toBe(false)
  expect(notesUnseen(device, ['Threads can be shared.'])).toBe(false)
  expect(notesUnseen(device, ['Projects take several folders.'])).toBe(true)
})

test('notes stay until dismissed, and a re-release with the same notes stays quiet', () => {
  const device = storage()
  notesUnseen(device, ['Threads can be shared.'])
  const next = ['Projects take several folders.', 'Apps update in place.']
  expect(notesUnseen(device, next)).toBe(true)
  expect(notesUnseen(device, next)).toBe(true)
  dismissNotes(device, next)
  expect(notesUnseen(device, next)).toBe(false)
  expect(notesUnseen(device, [...next])).toBe(false)
  expect(notesUnseen(device, ['Voice starts faster.'])).toBe(true)
})

test('a release without notes shows nothing', () => {
  const device = storage()
  notesUnseen(device, ['Threads can be shared.'])
  expect(notesUnseen(device, [])).toBe(false)
})
