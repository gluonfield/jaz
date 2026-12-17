import { expect, test } from 'bun:test'
import { fileTabId, pluginViewTab, publishedAppTab, refreshPluginTabs, sidePanelTabs } from '@/lib/sidePanelTabs'

const empty = { tabs: [], activeId: null }
const open = (state, tab) => sidePanelTabs(state, { type: 'open', tab })

test('files replace the empty picker, reuse a path, and preserve separate documents', () => {
  let state = open(empty, { id: 'file', kind: 'file', file: null })
  state = open(state, { id: 'file:a', kind: 'file', file: { path: '/a.md', location: { line: 1 } } })
  state = open(state, { id: 'file:b', kind: 'file', file: { path: '/b.md' } })
  state = open(state, { id: 'file:a', kind: 'file', file: { path: '/a.md', location: { line: 42 } } })
  expect(state.tabs).toHaveLength(2)
  expect(state.tabs[0].file.location.line).toBe(42)
  expect(state.tabs[1].file.path).toBe('/b.md')
  expect(state.activeId).toBe('file:a')
})

test('closing a tab selects its right neighbour, then left, then the empty state', () => {
  let state = empty
  for (const id of ['one', 'two', 'three']) {
    state = open(state, { id, kind: 'preview' })
  }
  state = sidePanelTabs(state, { type: 'select', id: 'two' })
  state = sidePanelTabs(state, { type: 'close', id: 'two' })
  expect(state.activeId).toBe('three')
  state = sidePanelTabs(state, { type: 'close', id: 'three' })
  expect(state.activeId).toBe('one')
  state = sidePanelTabs(state, { type: 'close', id: 'one' })
  expect(state).toEqual(empty)
})

test('closing an inactive tab keeps selection and stale actions cannot select a missing tab', () => {
  let state = open(empty, { id: 'terminal', kind: 'terminal' })
  state = open(state, { id: 'browser', kind: 'preview' })
  state = sidePanelTabs(state, { type: 'close', id: 'terminal' })
  expect(state.activeId).toBe('browser')
  expect(sidePanelTabs(state, { type: 'select', id: 'terminal' })).toBe(state)
  expect(sidePanelTabs(state, { type: 'close', id: 'terminal' })).toBe(state)
})

test('reordering retains selection, file locations, and hidden tabs', () => {
  let state = open(empty, { id: 'file', kind: 'file', file: { path: '/notes.md', location: { line: 12 } } })
  state = open(state, { id: 'side-chat', kind: 'side-chat' })
  state = open(state, { id: 'browser', kind: 'preview' })
  const reordered = sidePanelTabs(state, { type: 'reorder', ids: ['browser', 'file'] })
  expect(reordered.tabs.map((tab) => tab.id)).toEqual(['browser', 'file', 'side-chat'])
  expect(reordered.activeId).toBe('browser')
  expect(reordered.tabs[1]).toBe(state.tabs[0])
  expect(state.tabs.map((tab) => tab.id)).toEqual(['file', 'side-chat', 'browser'])
  expect(sidePanelTabs(reordered, { type: 'close', id: 'browser' }).activeId).toBe('file')
})

test('tabs opened beside another tab land to its right and fall back to the end', () => {
  let state = empty
  for (const id of ['one', 'two', 'three']) {
    state = open(state, { id, kind: 'preview' })
  }
  state = sidePanelTabs(state, { type: 'open', tab: { id: 'copy', kind: 'preview' }, after: 'one' })
  state = sidePanelTabs(state, { type: 'open', tab: { id: 'orphan', kind: 'preview' }, after: 'closed' })
  expect(state.tabs.map((tab) => tab.id)).toEqual(['one', 'copy', 'two', 'three', 'orphan'])
  expect(state.activeId).toBe('orphan')
})

test('a New tab is reused and gives its place to the next tab opened while it shows', () => {
  const blank = { id: 'new', kind: 'new' }
  const ids = (state) => state.tabs.map((tab) => tab.id)
  let state = open(open(empty, { id: 'one', kind: 'preview' }), { id: 'two', kind: 'preview' })
  state = open(state, blank)
  state = sidePanelTabs(state, { type: 'select', id: 'one' })
  state = open(state, blank)
  expect(ids(state)).toEqual(['one', 'two', 'new'])
  expect(state.activeId).toBe('new')

  state = sidePanelTabs(state, { type: 'reorder', ids: ['one', 'new', 'two'] })
  state = open(state, { id: 'terminal', kind: 'terminal' })
  expect(ids(state)).toEqual(['one', 'terminal', 'two'])
  expect(state.activeId).toBe('terminal')

  state = open(state, blank)
  state = open(state, { id: 'one', kind: 'preview' })
  expect(ids(state)).toEqual(['one', 'terminal', 'two'])
  expect(state.activeId).toBe('one')
})

test('a New tab stays when a tab opens beside another or while it is in the background', () => {
  const ids = (state) => state.tabs.map((tab) => tab.id)
  let state = open(open(empty, { id: 'one', kind: 'preview' }), { id: 'new', kind: 'new' })
  state = sidePanelTabs(state, { type: 'open', tab: { id: 'copy', kind: 'preview' }, after: 'one' })
  expect(ids(state)).toEqual(['one', 'copy', 'new'])
  state = open(state, { id: 'diff', kind: 'diff' })
  expect(ids(state)).toEqual(['one', 'copy', 'new', 'diff'])
  for (const id of ['one', 'copy', 'diff']) state = sidePanelTabs(state, { type: 'close', id })
  expect(state).toEqual({ tabs: [{ id: 'new', kind: 'new' }], activeId: 'new' })
  expect(sidePanelTabs(state, { type: 'close', id: 'new' })).toEqual(empty)
})

test('refetched plugin HTML updates mounted tabs without disturbing selection, order, or closed tabs', () => {
  const saved = { reference: 'example/status', file: 'status.json', title: 'Status', widget_code: '<p>Version 1</p>' }
  const standalone = { file: saved.file, title: 'Standalone', widget_code: '<p>Standalone</p>' }
  const closed = { ...saved, file: 'closed.json' }
  const terminal = { id: 'terminal', kind: 'terminal' }
  const openTabs = [pluginViewTab(saved), pluginViewTab(standalone), terminal, pluginViewTab(closed)]
  let state = sidePanelTabs(empty, { type: 'restore', tabs: openTabs })
  state = sidePanelTabs(state, { type: 'select', id: terminal.id })
  state = sidePanelTabs(state, { type: 'close', id: pluginViewTab(closed).id })

  const current = { ...saved, widget_code: '<p>Version 2</p>' }
  const tabs = refreshPluginTabs(state.tabs, [current, { ...standalone, widget_code: '<p>Another snapshot</p>' }, closed])
  expect(tabs.map((tab) => tab.id)).toEqual(state.tabs.map((tab) => tab.id))
  expect(tabs.find((tab) => tab.id === state.activeId)).toBe(terminal)
  expect(tabs[0].view).toBe(current)
  expect(tabs[1]).toBe(openTabs[1])
})

test('a published artifact reopens its own tab and a different one opens beside it', () => {
  let state = open(empty, publishedAppTab({ id: 'a1', title: 'Check points', kind: 'artifact' }))
  state = open(state, publishedAppTab({ id: 'a2', title: 'Route map' }))
  state = open(state, publishedAppTab({ id: 'a1', title: 'Check points v2' }))
  expect(state.tabs.map((tab) => tab.app.id)).toEqual(['a1', 'a2'])
  expect(state.activeId).toBe(state.tabs[0].id)
  expect(state.tabs[0].app).toEqual({ id: 'a1', title: 'Check points v2' })
})

test('same-path uploads open separately from each other and from the live file', () => {
  const path = 'reports/totals.csv'
  const tabs = [undefined, 'first', 'second', 'first'].reduce((state, inputId) => {
    const file = { path, inputId }
    return open(state, { id: fileTabId(file), kind: 'file', file })
  }, empty)
  expect(tabs.tabs.map(tab => tab.file.inputId)).toEqual([undefined, 'first', 'second'])
  expect(tabs.activeId).toBe(fileTabId({ path, inputId: 'first' }))
})
