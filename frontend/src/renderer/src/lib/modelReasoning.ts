import { useQuery } from '@tanstack/react-query'
import { acpAgentModelsReady, runtimeModelState } from './agentRuntimes'
import type { AgentSettings, ReasoningEffortOption } from './api/types'
import {
  modelCatalogQuery,
  type ModelSuggestion,
} from './models'
import {
  modelReasoningSelection,
  type ModelReasoningCatalog,
  type ModelReasoningSelection,
} from './reasoningEfforts'

export interface ModelReasoningState {
  modelSuggestions: ModelSuggestion[]
  modelsLoading: boolean
  modelsReady: boolean
  defaultModel?: string
  modelsError?: string
  reasoningOptions: ReasoningEffortOption[]
  effectiveReasoningEffort: string
  reasoningStatus: ModelReasoningSelection['status']
  reasoningBlocked: boolean
  reasoningForModel: (model: string, effort: string) => ModelReasoningSelection
}

export function useModelReasoningState({
  settings,
  agent,
  model,
  reasoningEffort,
  provider,
  settingsMode = false,
}: {
  settings: AgentSettings | undefined
  agent: string
  model: string
  reasoningEffort: string
  provider: string | undefined
  settingsMode?: boolean
}): ModelReasoningState {
  const { usesProvider, defaultEffort } = runtimeModelState(settings, agent, provider)
  const enabled = acpAgentModelsReady(settings, agent, provider)
  const catalogQuery = modelCatalogQuery(agent, provider, settings)
  const query = useQuery({
    ...catalogQuery,
    enabled,
    ...(settingsMode ? { staleTime: 0 } : {}),
  })
  const ready = enabled && query.isSuccess
  const models = ready ? query.data.models : []
  const modelSuggestions = settingsMode ? models.filter((model) => !model.unavailable) : models
  const defaultModel = ready ? query.data.defaultModel : undefined
  const catalog: ModelReasoningCatalog = ready && modelSuggestions.length > 0
    ? { status: 'ready', suggestions: modelSuggestions, unknownModel: usesProvider ? 'unavailable' : 'ready' }
    : { status: query.isError || ready ? 'error' : 'pending' }
  const reasoningForModel = (nextModel: string, effort: string) => modelReasoningSelection({
    settings,
    agent,
    model: nextModel || defaultModel || '',
    requested: effort,
    inherited: defaultEffort,
    settingsMode,
    catalog,
  })
  const reasoning = reasoningForModel(model, reasoningEffort)
  return {
    modelSuggestions,
    modelsLoading: enabled && query.isPending,
    modelsReady: ready && modelSuggestions.length > 0,
    defaultModel,
    modelsError: !enabled ? undefined : query.error?.message || (ready && modelSuggestions.length === 0
      ? 'No models reported by this agent.'
      : undefined),
    reasoningOptions: reasoning.options,
    effectiveReasoningEffort: reasoning.effectiveEffort,
    reasoningStatus: reasoning.status,
    reasoningBlocked: reasoning.blocked,
    reasoningForModel,
  }
}
