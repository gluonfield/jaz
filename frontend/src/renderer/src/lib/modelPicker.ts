import type { ReasoningEffortOption } from '@/lib/api/types'
import { formatModelLabel, modelSuggestionFor, retiredOpenAIModel, type ModelSuggestion } from '@/lib/modelSuggestion'

export interface PickerAgentOption {
  id: string
  label?: string
  logoAgent?: string
  provider?: string
}

export type ModelPickerOption = Pick<ModelSuggestion, 'value' | 'label' | 'aliases' | 'group' | 'unavailable'> & { reasoning?: ModelSuggestion['reasoning'] }

export function unavailableModelMessage(agent: string, model: string, models: ModelPickerOption[], catalogError?: string): string {
  if (catalogError && (agent === 'antigravity' || agent === 'jaz')) return catalogError
  const selected = modelSuggestionFor(models, model)
  if (selected) return selected.unavailable ?? ''
  if (!models.length) return ''
  if (models.every((item) => item.unavailable)) return 'Connect a provider to use these models.'
  if (!model || (agent !== 'antigravity' && !models.some((item) => item.group))) return ''
  return `${formatModelLabel(model)} is no longer listed. Choose an available model.`
}

export interface ModelSelection {
  model: string
  effort: string
  fastMode?: boolean
}

const pickerEffortLabels: Record<string, string> = { xhigh: 'Xhigh', ultra: 'Ultra', ultracode: 'Ultracode' }

export function pickerEffortOptions(options: ReasoningEffortOption[]): ReasoningEffortOption[] {
  return ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'persistent'].flatMap((value) => {
    const option = options.find((option) => option.value === value)
      ?? (value === 'ultracode' ? options.find((option) => option.value === 'ultra') : undefined)
    if (!option) return []
    return [{ ...option, label: pickerEffortLabels[option.value] ?? option.label }]
  })
}

export function parseModelSelections(raw: string | null): Record<string, ModelSelection> {
  try {
    const parsed: Record<string, Partial<ModelSelection> | null> = JSON.parse(raw ?? '{}')
    return Object.fromEntries(Object.entries(parsed).flatMap(([key, value]) => {
      if (typeof value?.model !== 'string' || typeof value.effort !== 'string' || retiredOpenAIModel(value.model)) return []
      const selection: ModelSelection = { model: value.model, effort: value.effort }
      if (typeof value.fastMode === 'boolean') selection.fastMode = value.fastMode
      return [[key, selection]]
    }))
  } catch {
    return {}
  }
}
