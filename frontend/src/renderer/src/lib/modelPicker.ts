import type { ReasoningEffortOption } from '@/lib/api/types'
import type { ModelSuggestion } from '@/lib/modelSuggestion'

export interface PickerAgentOption {
  id: string
  label?: string
  logoAgent?: string
  provider?: string
  source?: 'local' | 'cloud'
}

export type ModelPickerOption = Pick<ModelSuggestion, 'value' | 'label' | 'aliases'> & { reasoning?: ModelSuggestion['reasoning'] }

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
    const parsed = JSON.parse(raw ?? '{}')
    return Object.fromEntries(Object.entries(parsed).flatMap(([key, entry]) => {
      const value = entry as Partial<ModelSelection> | null
      return value != null && typeof value.model === 'string' && typeof value.effort === 'string'
        ? [[key, { model: value.model, effort: value.effort, ...(typeof value.fastMode === 'boolean' ? { fastMode: value.fastMode } : {}) }]] : []
    }))
  } catch {
    return {}
  }
}
