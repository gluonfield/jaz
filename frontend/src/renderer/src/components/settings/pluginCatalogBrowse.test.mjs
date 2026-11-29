import { expect, test } from 'bun:test'
import { browsePlugins, catalogPage, indexPlugins, PLUGINS_PER_PAGE } from './pluginCatalogBrowse'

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

test('page boundaries preserve order and every result across categories', () => {
  const entries = Array.from({ length: 275 }, (_, i) => {
    const id = `plugin-${String(i).padStart(3, '0')}`
    return plugin(id, i % 2 === 0 ? 'finance' : 'development')
  })
  const browse = browsePlugins(indexPlugins(entries.toReversed()), '', '')
  const pages = Array.from({ length: Math.ceil(browse.total / PLUGINS_PER_PAGE) }, (_, page) => catalogPage(browse.groups, page))
  expect(pages.every((groups) => groups.flatMap((group) => group.plugins).length <= PLUGINS_PER_PAGE)).toBe(true)
  expect(pages.flat(2).flatMap((group) => group.plugins.map((item) => item.id))).toEqual([
    ...entries.filter((entry) => entry.category === 'development').map((entry) => entry.id),
    ...entries.filter((entry) => entry.category === 'finance').map((entry) => entry.id),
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
