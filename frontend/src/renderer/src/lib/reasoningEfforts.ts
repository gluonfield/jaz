import type { AgentSettings, ReasoningEffortOption } from './api/types'
import { modelSuggestionFor, type ModelSuggestion } from './modelSuggestion'

const REASONING_LABELS: Record<string, string> = {
  '': 'Default',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
  ultracode: 'Ultracode',
  persistent: 'Persistent',
}

export const REASONING_EFFORT_OPTIONS: ReasoningEffortOption[] = [
  { value: '', label: 'Default' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
]

function acpReasoningEffortOptions(
  settings: AgentSettings | undefined,
  agent: string,
): ReasoningEffortOption[] {
  // An explicit empty list means the agent has no reasoning efforts of its own —
  // e.g. Antigravity, whose levels come with each model. Honor that; only fall
  // back to a generic list when the agent's options haven't loaded.
  return settings?.acp_options?.[agent]?.reasoning_efforts ?? REASONING_EFFORT_OPTIONS
}

export function reasoningEffortLabel(
  value: string | undefined,
  options: ReasoningEffortOption[],
): string {
  const effort = value ?? ''
  return options.find((option) => option.value === effort)?.label ?? REASONING_LABELS[effort] ?? (effort || 'Default')
}

// Settings screens treat '' as "no effort configured" (shown as "None") rather
// than "inherit the default".
function settingsReasoningOptions(options: ReasoningEffortOption[]): ReasoningEffortOption[] {
  return dedupeReasoningOptions(options)
    .filter((option) => option.value !== 'none')
    .map((option) => (option.value === '' ? { ...option, label: 'None' } : option))
}

export interface ModelReasoningSelection {
  options: ReasoningEffortOption[]
  effectiveEffort: string
  supported: boolean
  status: 'pending' | 'error' | 'ready'
  blocked: boolean
}

export type ModelReasoningCatalog =
  | { status: 'pending' | 'error' }
  | {
      status: 'ready'
      suggestions: ModelSuggestion[]
      unknownModel: 'ready' | 'unavailable'
    }

// Resolves the effort a thread starts at, which is also the one shown: the pick,
// else the effort saved for the agent, else the model's default.
export function modelReasoningSelection({
  settings,
  agent,
  model,
  requested,
  inherited,
  settingsMode,
  catalog,
}: {
  settings: AgentSettings | undefined
  agent: string
  model: string
  requested: string
  inherited: string
  settingsMode: boolean
  catalog: ModelReasoningCatalog
}): ModelReasoningSelection {
  const effort = requested.trim()
  const suggestion = catalog.status === 'ready' ? modelSuggestionFor(catalog.suggestions, model) : undefined
  const status = catalog.status === 'ready' ? suggestion?.reasoning.status ?? catalog.unknownModel : catalog.status
  // A saved Antigravity id such as gemini-4-neon-high names the level it runs at.
  const named = suggestion?.reasoning.efforts?.find((level) => model === `${suggestion.value}-${level}`)
  const wanted = effort || named || inherited
  if (status === 'pending' || status === 'error') {
    return { options: [], effectiveEffort: wanted, supported: true, status, blocked: wanted !== '' }
  }
  const options = status === 'unavailable' ? [] : reasoningOptions(settings, agent, suggestion, settingsMode)
  const offered = [wanted, inherited, suggestion?.reasoning.default_effort]
    .find((level) => level && supportedReasoningEffort(level, options))
  return {
    options,
    // `none` keeps the agent's saved effort off a model that lacks it.
    effectiveEffort: wanted && (offered ?? 'none'),
    supported: supportedReasoningEffort(effort, options),
    status: 'ready',
    blocked: false,
  }
}

export function supportedReasoningEffort(value: string, options: ReasoningEffortOption[]): boolean {
  const effort = value.trim()
  // `none` clears Jaz's inherited session effort; it is valid even when the
  // provider does not advertise a user-selectable "none" level.
  return (
    effort === '' || effort === 'none' || options.some((option) => option.value === effort)
  )
}

function reasoningOptions(
  settings: AgentSettings | undefined,
  agent: string,
  suggestion: ModelSuggestion | undefined,
  settingsMode: boolean,
): ReasoningEffortOption[] {
  if (!suggestion) {
    const agentOptions = acpReasoningEffortOptions(settings, agent)
    return settingsMode ? settingsReasoningOptions(agentOptions) : agentOptions
  }
  const values = suggestion.reasoning.efforts ?? []
  if (values.length === 0) return []
  const options = [
    { value: '', label: settingsMode ? 'None' : 'Default' },
    ...values.filter((value) => !settingsMode || value !== 'none').map(reasoningOption),
  ]
  return settingsMode ? settingsReasoningOptions(options) : dedupeReasoningOptions(options)
}

function reasoningOption(value: string): ReasoningEffortOption {
  return { value, label: REASONING_LABELS[value] ?? value }
}

function dedupeReasoningOptions(options: ReasoningEffortOption[]): ReasoningEffortOption[] {
  const seen = new Set<string>()
  const out: ReasoningEffortOption[] = []
  for (const option of options) {
    if (seen.has(option.value)) continue
    seen.add(option.value)
    out.push(option)
  }
  return out
}
