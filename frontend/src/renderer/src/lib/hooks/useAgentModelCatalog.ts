import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { agentLabel } from '@/lib/agentLabel'
import { localPickerAgents, runtimeModelState } from '@/lib/agentRuntimes'
import { resolveCloudModelSelection } from '@/lib/api/cloudThreads'
import { agentSettingsQuery } from '@/lib/api/settings'
import type { ReasoningEffortOption } from '@/lib/api/types'
import { useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { useExperimentalFeatures } from '@/lib/experimentalFeatures'
import { useCloudModelProfilesQuery } from '@/lib/hooks/useCloudCatalogQueries'
import type { ModelPickerOption, PickerAgentOption } from '@/lib/modelPicker'
import { useModelReasoningState } from '@/lib/modelReasoning'

export interface AgentModelCatalogInput {
  enabled?: boolean
  agent?: string
  provider?: string
  model?: string
  effort?: string
}

export interface AgentSelectOption {
  value: string
  label: string
}

export interface PickedAgentSelection {
  agent: string
  provider: string
  label: string
  model: string
  effort: string
  resolvedAgent: string
  botPatch: { agent: string; model?: string; reasoning_effort?: string }
}

export interface AgentModelCatalogResult {
  usingCloud: boolean
  ready: boolean
  loading: boolean
  agents: string[]
  agentItems?: PickerAgentOption[]
  agentOptions: AgentSelectOption[]
  agent: string
  defaultAgent: string
  model: string
  modelSuggestions: ModelPickerOption[]
  modelsError?: string
  effort: string
  requestedEffort: string
  effortOptions: ReasoningEffortOption[]
  pickAgent: (nextAgent: string) => PickedAgentSelection
}

// Single transport-neutral model catalog for Bot settings, Loop forms, and
// dialogs: resolves either Cloud model profiles or Local ACP agent catalogs
// behind one shape so picker UIs stay free of Cloud/Local branching.
export function useAgentModelCatalog(input: AgentModelCatalogInput = {}): AgentModelCatalogResult {
  const enabled = input.enabled ?? true
  const cloud = useCloudSession()
  const cloudOnly = useIsCloudOnly()
  const usingCloud = cloudOnly || cloud.active
  const settingsQuery = useQuery({ ...agentSettingsQuery, enabled: enabled && !usingCloud })
  const cloudProfilesQuery = useQuery({ ...useCloudModelProfilesQuery(), enabled: enabled && usingCloud && cloud.active })
  const settings = usingCloud ? undefined : settingsQuery.data
  const cloudProfiles = useMemo(
    () => (usingCloud ? (cloudProfilesQuery.data ?? []) : []),
    [cloudProfilesQuery.data, usingCloud],
  )
  const experimental = useExperimentalFeatures()
  const currentAgent = input.agent ?? ''
  const localAgents = useMemo(() => localPickerAgents(settings, experimental).agents, [settings, experimental])
  const localAgent = localAgents.includes(currentAgent) ? currentAgent : ''
  const cloudSelection = useMemo(
    () =>
      usingCloud
        ? resolveCloudModelSelection(cloudProfiles, {
            profileId: input.provider || input.agent,
            agent: input.agent,
            model: input.model,
            effort: input.effort,
          })
        : null,
    [cloudProfiles, input.agent, input.effort, input.model, input.provider, usingCloud],
  )
  const localRuntime = runtimeModelState(settings, localAgent, input.provider)
  const localModel = input.model || localRuntime.defaultModel
  const localReasoning = useModelReasoningState({
    settings,
    agent: localAgent,
    model: localModel,
    reasoningEffort: input.effort ?? '',
    provider: localRuntime.provider,
  })

  const agents = usingCloud ? (cloudSelection?.agents ?? []) : localAgents
  const agent = usingCloud ? (cloudSelection?.profileId || currentAgent) : currentAgent
  const defaultAgent = usingCloud
    ? (cloudSelection?.profileId ?? '')
    : localAgent || localAgents[0] || ''
  const ready = usingCloud ? (!cloud.active || cloudProfilesQuery.isSuccess) : settingsQuery.isSuccess

  const agentOptions = useMemo<AgentSelectOption[]>(() => {
    const items: PickerAgentOption[] = cloudSelection?.agentItems ?? localAgents.map((id) => ({ id }))
    return items.map(({ id, label }) => ({ value: id, label: label || agentLabel(id) }))
  }, [cloudSelection, localAgents])

  const pickAgent = (nextAgent: string): PickedAgentSelection => {
    if (usingCloud) {
      const picked = resolveCloudModelSelection(cloudProfiles, { profileId: nextAgent })
      const resolvedAgent = picked.profile?.agent || nextAgent
      return {
        agent: nextAgent,
        provider: nextAgent,
        label: picked.profile?.display_name || agentLabel(nextAgent),
        model: picked.model,
        effort: picked.effort,
        resolvedAgent,
        botPatch: { agent: resolvedAgent, model: picked.model, reasoning_effort: picked.effort },
      }
    }
    return {
      agent: nextAgent,
      provider: '',
      label: agentLabel(nextAgent),
      model: '',
      effort: '',
      resolvedAgent: nextAgent,
      botPatch: { agent: nextAgent },
    }
  }

  return {
    usingCloud,
    ready,
    loading: usingCloud ? cloudProfilesQuery.isPending : localReasoning.modelsLoading,
    agents,
    agentItems: usingCloud ? cloudSelection?.agentItems : undefined,
    agentOptions,
    agent,
    defaultAgent,
    model: usingCloud ? (cloudSelection?.model ?? '') : localModel,
    modelsError: localReasoning.modelsError,
    modelSuggestions: usingCloud ? (cloudSelection?.modelSuggestions ?? []) : localReasoning.modelSuggestions,
    effort: usingCloud ? (cloudSelection?.effort ?? '') : localReasoning.effectiveReasoningEffort,
    requestedEffort: usingCloud ? (cloudSelection?.effort ?? '') : input.effort || localRuntime.defaultEffort,
    effortOptions: usingCloud ? (cloudSelection?.effortOptions ?? []) : localReasoning.reasoningOptions,
    pickAgent,
  }
}
