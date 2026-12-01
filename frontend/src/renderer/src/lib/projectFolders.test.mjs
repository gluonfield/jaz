import { expect, test } from 'bun:test'
import { addFolder, defaultFolder, folderName, makeDefault, removeFolder } from './projectFolders'

const laptop = { id: 'f1', device_id: 'laptop', path: '/work/jaz', label: 'jaz', is_default: false, worktree_mode: 'lazy' }
const desk = { id: 'f2', device_id: 'desk', path: '/src/jaz', label: 'jaz', is_default: true, worktree_mode: 'always' }
const docs = { id: 'f3', device_id: 'desk', path: '/src/docs', label: 'docs', is_default: false, worktree_mode: 'off' }

test('chats on a computer start in the project default there, else its first folder', () => {
  expect(defaultFolder([laptop, docs, desk], 'desk')).toBe(desk)
  expect(defaultFolder([laptop, desk, docs], 'laptop')).toBe(laptop)
  expect(defaultFolder([laptop, desk], 'phone')).toBeUndefined()
  expect(defaultFolder([laptop, desk], undefined)).toBeUndefined()
})

test('folders added here leave identity and worktree mode to the backend', () => {
  const first = addFolder([], 'desk', '/src/api/')
  expect(first).toEqual([{ path: '/src/api/', is_default: true }])
  expect(defaultFolder(first, 'desk')).toBe(first[0])
  expect(folderName(first[0])).toBe('api')
  expect(addFolder([laptop, desk], 'laptop', '/src/api').at(-1)).toEqual({ path: '/src/api', is_default: false })
  const same = [laptop, desk]
  expect(addFolder(same, 'desk', '/src/jaz')).toBe(same)
  expect(addFolder(same, 'laptop', '/src/jaz')).toHaveLength(3)
})

test('the project keeps exactly one default as folders are chosen and removed', () => {
  expect(makeDefault([laptop, desk, docs], docs).map((folder) => folder.is_default)).toEqual([false, false, true])
  expect(removeFolder([laptop, desk, docs], desk).map((folder) => [folder.id, folder.is_default])).toEqual([['f1', true], ['f3', false]])
  expect(removeFolder([laptop, desk, docs], docs)).toEqual([laptop, desk])
  expect(removeFolder([desk], desk)).toEqual([])
})
