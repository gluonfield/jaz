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

export function modelReasoningEffortOptions(
  settings: AgentSettings | undefined,
  agent: string,
  model: string,
  suggestions: ModelSuggestion[],
): ReasoningEffortOption[] {
  return reasoningOptions(settings, agent, model, suggestions, false)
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

export function modelReasoningSelection({
  settings,
  agent,
  model,
  requested,
  inherited = '',
  settingsMode,
  catalog,
}: {
  settings: AgentSettings | undefined
  agent: string
  model: string
  requested: string
  // The effort saved for the agent, which a start without one runs at.
  inherited?: string
  settingsMode: boolean
  catalog: ModelReasoningCatalog
}): ModelReasoningSelection {
  const effort = requested.trim()
  if (catalog.status !== 'ready') {
    return {
      options: [],
      effectiveEffort: effort,
      supported: true,
      status: catalog.status,
      blocked: effort !== '',
    }
  }
  const suggestion = modelSuggestionFor(catalog.suggestions, model)
  const capabilityStatus = suggestion?.reasoning.status ?? catalog.unknownModel
  if (capabilityStatus === 'pending') {
    return { options: [], effectiveEffort: effort, supported: true, status: 'pending', blocked: effort !== '' }
  }
  if (capabilityStatus === 'unavailable') {
    return {
      options: [],
      effectiveEffort: 'none',
      supported: supportedReasoningEffort(effort, []),
      status: 'ready',
      blocked: false,
    }
  }
  const options = reasoningOptions(settings, agent, model, catalog.suggestions, settingsMode)
  // A saved Antigravity id such as gemini-4-neon-high names the level it runs at.
  const named = suggestion?.reasoning.efforts?.find((level) => model === `${suggestion.value}-${level}`)
  const wanted = [effort, named, inherited].filter((level) => level)
  return {
    options,
    // `none` keeps the inherited effort off a model that lacks it.
    effectiveEffort: wanted.length === 0
      ? ''
      : [...wanted, suggestion?.reasoning.default_effort].find((level) => level && supportedReasoningEffort(level, options)) ?? 'none',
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
  model: string,
  suggestions: ModelSuggestion[],
  settingsMode: boolean,
): ReasoningEffortOption[] {
  const suggestion = modelSuggestionFor(suggestions, model)
  if (!suggestion) {
    const agentOptions = acpReasoningEffortOptions(settings, agent)
    return settingsMode ? settingsReasoningOptions(agentOptions) : agentOptions
  }
  if (suggestion.reasoning.status !== 'ready') return []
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
