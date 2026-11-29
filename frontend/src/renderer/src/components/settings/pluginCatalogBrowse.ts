import type { Plugin } from '@/lib/api/plugins'
import { categoryLabel, pluginNeedsConfig } from '@/components/settings/pluginFormatting'

const preferredGroups = ['Popular', 'Meetings', 'Productivity']
export const PLUGINS_PER_PAGE = 36

type CatalogGroup = { label: string; plugins: Plugin[] }

function normalize(value: string): string {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export function indexPlugins(plugins: Plugin[]) {
  return plugins.map((plugin) => {
    const category = categoryLabel(plugin.category)
    const search = normalize([
      plugin.id, plugin.display_name, plugin.description, plugin.author, category,
      ...(plugin.keywords ?? []), ...(plugin.skills?.map((skill) => skill.name) ?? []),
    ].join(' '))
    return { plugin, category, search }
  }).sort((a, b) => a.plugin.display_name.localeCompare(b.plugin.display_name) || a.plugin.id.localeCompare(b.plugin.id))
}

export function browsePlugins(index: ReturnType<typeof indexPlugins>, query: string, category: string) {
  const terms = normalize(query).split(' ').filter(Boolean)
  const connectedPlugins: Plugin[] = []
  const byCategory = new Map<string, Plugin[]>()
  let total = 0
  for (const item of index) {
    if (category && item.category !== category) continue
    if (!terms.every((term) => item.search.includes(term))) continue
    const { plugin } = item
    const active = plugin.auth?.connected ?? (plugin.installed && plugin.enabled && plugin.origin !== 'builtin' && !pluginNeedsConfig(plugin))
    if (active) connectedPlugins.push(plugin)
    if (active && !plugin.auth?.multi_account) continue
    const label = !category && plugin.origin === 'builtin' ? 'Popular' : item.category
    const group = byCategory.get(label)
    if (group) group.push(plugin)
    else byCategory.set(label, [plugin])
    total++
  }
  const labels = [...preferredGroups, ...[...byCategory.keys()].filter((label) => !preferredGroups.includes(label)).sort()]
  const groups = labels.flatMap((label) => {
    const plugins = byCategory.get(label)
    return plugins ? [{ label, plugins }] : []
  })
  return { connectedPlugins, groups, total }
}

export function catalogPage(groups: CatalogGroup[], page: number): CatalogGroup[] {
  let offset = page * PLUGINS_PER_PAGE
  let remaining = PLUGINS_PER_PAGE
  const out: CatalogGroup[] = []
  for (const group of groups) {
    if (offset >= group.plugins.length) {
      offset -= group.plugins.length
      continue
    }
    const plugins = group.plugins.slice(offset, offset + remaining)
    out.push({ label: group.label, plugins })
    offset = 0
    remaining -= plugins.length
    if (remaining === 0) break
  }
  return out
}
