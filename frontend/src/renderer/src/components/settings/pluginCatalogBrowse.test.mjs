import { expect, test } from 'bun:test'
import { modelViewerPlugin } from '@/lib/modelViewer'
import { browsePlugins, indexPlugins, PLUGIN_BATCH, revealedGroups } from './pluginCatalogBrowse'

function plugin(id, category, overrides = {}) {
  return {
    id, name: id, display_name: id, category,
    origin: 'marketplace', installed: false, enabled: false,
    icon: { kind: 'initials', value: id.slice(0, 2) },
    ...overrides,
  }
}

test('search combines category, publisher and product terms across the full catalog', () => {
  const index = indexPlugins([
    plugin('beta', 'crm', { display_name: 'Café Sales', author: 'North Star', keywords: ['Accounts'] }),
    plugin('acme-crm', 'crm', { author: 'South Star', keywords: ['Accounts'] }),
    plugin('acme-docs', 'productivity', { author: 'North Star', keywords: ['Accounts'] }),
  ])
  const browse = browsePlugins(index, '  cafe, North accounts ', 'CRM')
  expect(browse.total).toBe(1)
  expect(browse.groups.flatMap((group) => group.plugins.map((item) => item.id))).toEqual(['beta'])
  expect(browsePlugins(index, 'north', 'Productivity').total).toBe(1)
  expect(browsePlugins(index, 'unknown', '').total).toBe(0)
})

test('each revealed batch appends in order, never repeats a plugin, and merges a category split across batches', () => {
  const entries = Array.from({ length: 275 }, (_, i) => {
    const id = `plugin-${String(i).padStart(3, '0')}`
    return plugin(id, i % 2 === 0 ? 'finance' : 'development')
  })
  const browse = browsePlugins(indexPlugins(entries.toReversed()), '', '')
  let previous = []
  for (let limit = PLUGIN_BATCH; limit < browse.total + PLUGIN_BATCH; limit += PLUGIN_BATCH) {
    const revealed = revealedGroups(browse.groups, limit)
    const labels = revealed.map((group) => group.label)
    const ids = revealed.flatMap((group) => group.plugins.map((item) => item.id))
    expect(new Set(labels).size).toBe(labels.length)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBe(Math.min(limit, browse.total))
    expect(ids.slice(0, previous.length)).toEqual(previous)
    previous = ids
  }
  expect(previous).toEqual([
    ...entries.filter((entry) => entry.category === 'development').map((entry) => entry.id),
    ...entries.filter((entry) => entry.category === 'finance').map((entry) => entry.id),
  ])
  expect(revealedGroups(browse.groups, 4 * PLUGIN_BATCH).map((group) => [group.label, group.plugins.length])).toEqual([
    ['Development', 137],
    ['Finance', 4 * PLUGIN_BATCH - 137],
  ])
})

test('connected plugins stay visible and only multi-account plugins also remain in browse', () => {
  const auth = { kind: 'oauth', status: 'available', connected: true }
  const config = { installed: true, enabled: true, origin: 'git', config_variables: [{ name: 'API_KEY', required: true }] }
  const index = indexPlugins([
    plugin('active', 'productivity', { installed: true, enabled: true, origin: 'git', auth }),
    plugin('multi', 'productivity', { installed: true, enabled: true, origin: 'builtin', auth: { ...auth, multi_account: true } }),
    plugin('configured', 'productivity', { ...config, config_set: { API_KEY: true } }),
    plugin('key-required', 'productivity', config),
  ])
  const browse = browsePlugins(index, '', 'Productivity')
  expect(browse.connectedPlugins.map((item) => item.id)).toEqual(['active', 'configured', 'multi'])
  expect(browse.groups[0].plugins.map((item) => item.id)).toEqual(['key-required', 'multi'])
})

test('the built-in 3D Model Viewer is Connected until it is disconnected, then offered under Popular', () => {
  const connected = browsePlugins(indexPlugins([modelViewerPlugin(true)]), '', '')
  expect(connected.connectedPlugins.map((item) => item.display_name)).toEqual(['3D Model Viewer'])
  expect(connected.total).toBe(0)
  const disconnected = browsePlugins(indexPlugins([modelViewerPlugin(false)]), 'step', '')
  expect(disconnected.connectedPlugins).toEqual([])
  expect(disconnected.groups.map((group) => [group.label, group.plugins.map((item) => item.display_name)])).toEqual([
    ['Popular', ['3D Model Viewer']],
  ])
})
