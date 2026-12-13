import { expect, test } from 'bun:test'
import { pluginIdFromTarget, pluginSuggestions, taggedPluginId } from './pluginMentions'

const plugin = (id, display_name, state = {}) => ({ id, display_name, description: `${display_name} tools`, installed: true, enabled: true, ...state })

test('only installed, switched-on plugins can be tagged, as a plugin: link in the message text', () => {
  const items = pluginSuggestions([
    plugin('wolfram', 'Wolfram'),
    plugin('slack', 'Slack', { installed: false }),
    plugin('telegram', 'Telegram', { enabled: false }),
    plugin('google-calendar', 'Google [Calendar]'),
  ], '')

  expect(items.map((item) => [item.label, item.detail, item.insert, item.expansion])).toEqual([
    ['Wolfram', 'Wolfram tools', '@Wolfram', '[@Wolfram](plugin:wolfram)'],
    ['Google [Calendar]', 'Google [Calendar] tools', '@Google Calendar', '[@Google Calendar](plugin:google-calendar)'],
  ])
  expect(items.map((item) => taggedPluginId(item.expansion))).toEqual(['wolfram', 'google-calendar'])
})

test('typing narrows plugins to the closest names and keeps the list short', () => {
  const plugins = ['Gamma', 'Google Calendar', 'GitHub', 'Wolfram', 'Figma', 'Granola', 'Gmail', 'Grafana', 'Glean'].map((name) => plugin(name.toLowerCase(), name))

  expect(pluginSuggestions(plugins, 'gcal').map((item) => item.label)).toEqual(['Google Calendar'])
  expect(pluginSuggestions(plugins, 'gm').map((item) => item.label)).toEqual(['Gmail', 'Gamma', 'Figma'])
  expect(pluginSuggestions(plugins, 'g')).toHaveLength(6)
  expect(pluginSuggestions(plugins, 'zz')).toEqual([])
})

test('paths, threads and bots are not read as plugins', () => {
  expect(pluginIdFromTarget('plugin:wolfram')).toBe('wolfram')
  expect(pluginIdFromTarget('bot:20260930T101500-abcdef12')).toBeUndefined()
  expect(taggedPluginId('[@notes.md](/repo/plugin:notes.md)')).toBeUndefined()
  expect(taggedPluginId('[$paper](/tmp/SKILL.md)')).toBeUndefined()
})
