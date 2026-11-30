import type { Plugin } from '@/lib/api/plugins'
import { categoryLabel, pluginNeedsConfig } from '@/components/settings/pluginFormatting'

const preferredGroups = ['Popular', 'Meetings', 'Productivity']
export const PLUGIN_BATCH = 36

export type CatalogGroup = { label: string; plugins: Plugin[] }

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

export function revealedGroups(groups: CatalogGroup[], limit: number): CatalogGroup[] {
  const out: CatalogGroup[] = []
  for (const group of groups) {
    if (limit <= 0) break
    const plugins = group.plugins.slice(0, limit)
    out.push({ label: group.label, plugins })
    limit -= plugins.length
  }
  return out
}
