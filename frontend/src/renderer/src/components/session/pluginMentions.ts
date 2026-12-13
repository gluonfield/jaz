import type { Plugin } from '@/lib/api/plugins'
import type { SuggestionItem } from './ComposerSuggestions'
import { fuzzyRank } from './fuzzy'
import { decodeMentions, encodeMention, mentionLabelText } from './mentionCodec'

const TARGET_PREFIX = 'plugin:'
const MAX_PLUGIN_SUGGESTIONS = 6

export function pluginIdFromTarget(target: string): string | undefined {
  return target.startsWith(TARGET_PREFIX) ? target.slice(TARGET_PREFIX.length) : undefined
}

// The plugin a composer token tags, read from the token's wire form.
export function taggedPluginId(expansion: string): string | undefined {
  const target = decodeMentions(expansion)[0]?.mention?.target
  return target === undefined ? undefined : pluginIdFromTarget(target)
}

// The plugins a message can tag: installed and switched on, best match first.
export function pluginSuggestions(plugins: Plugin[], query: string): SuggestionItem[] {
  return fuzzyRank(plugins.filter((plugin) => plugin.installed && plugin.enabled), query, (plugin) => plugin.display_name)
    .slice(0, MAX_PLUGIN_SUGGESTIONS)
    .map(({ item: plugin, match }) => {
      const label = mentionLabelText(plugin.display_name)
      return {
        kind: 'plugin',
        label: plugin.display_name,
        detail: plugin.description,
        indices: match.indices,
        plugin,
        insert: `@${label}`,
        expansion: encodeMention('@', label, `${TARGET_PREFIX}${plugin.id}`),
      }
    })
}
