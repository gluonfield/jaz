import { threadState, type Thread } from '@/lib/api/canonicalThreadTypes'
import { queryOptions } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/response'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import type { ModelPickerOption, PickerAgentOption } from '@/lib/modelPicker'
import { formatModelLabel, modelSuggestionFor } from '@/lib/modelSuggestion'
import { reasoningEffortLabel } from '@/lib/reasoningEfforts'
import { keys } from '@/lib/query/keys'
import { get as cloudGet } from './client'
import type { ConnectedMachine } from './serverTypes'
import type { ReasoningEffortOption, Session } from './types'

export type RawCloudModelOption = string | ModelPickerOption

export interface CloudModelProfile {
  profile_id: string
  provider: string
  base_url?: string
  display_name?: string
  agent?: string
  scope?: 'org' | 'user'
  account_label?: string
  default_model?: string
  default_effort?: string
  models?: ModelPickerOption[]
}

type RawCloudModelProfile = Omit<CloudModelProfile, 'models'> & {
  models?: RawCloudModelOption[] | null
}

const CLOUD_PROVIDER_META: Record<string, { label: string; logoAgent: string }> = {
  openai: { label: 'Codex', logoAgent: 'codex' },
  azure_openai: { label: 'Codex Azure', logoAgent: 'codex' },
  codex_oauth: { label: 'Codex', logoAgent: 'codex' },
  anthropic: { label: 'Claude', logoAgent: 'claude' },
  vertex_anthropic: { label: 'Claude', logoAgent: 'claude' },
  bedrock: { label: 'Claude Bedrock', logoAgent: 'claude' },
  bedrock_anthropic: { label: 'Claude Bedrock', logoAgent: 'claude' },
  claude_oauth: { label: 'Claude', logoAgent: 'claude' },
  antigravity_oauth: { label: 'Antigravity', logoAgent: 'antigravity' },
  kimi_oauth: { label: 'Kimi', logoAgent: 'kimi' },
  xai: { label: 'Grok', logoAgent: 'grok' },
  grok: { label: 'Grok', logoAgent: 'grok' },
  vertex: { label: 'Vertex AI', logoAgent: 'gemini' },
  vertex_gemini: { label: 'Vertex AI', logoAgent: 'gemini' },
  vertex_interactions: { label: 'Vertex AI', logoAgent: 'gemini' },
  gemini: { label: 'Gemini', logoAgent: 'gemini' },
  meta: { label: 'Meta Llama', logoAgent: 'muse' },
  llama: { label: 'Meta Llama', logoAgent: 'muse' },
  openrouter: { label: 'OpenRouter', logoAgent: 'codex' },
}

function canonicalOrgProviderFamily(provider: string): string {
  switch (provider) {
    case 'vertex':
    case 'vertex_gemini':
    case 'vertex_interactions':
    case 'gemini':
      return 'gemini'
    case 'xai':
    case 'grok':
      return 'xai'
    default:
      return provider
  }
}

function providerPriority(provider: string): number {
  switch (provider) {
    case 'vertex':
      return 3
    case 'vertex_gemini':
    case 'vertex_interactions':
      return 2
    case 'gemini':
      return 1
    default:
      return 0
  }
}

function modelIdentityKey(value: string): string {
  const lowered = value.toLowerCase()
  const idx = lowered.indexOf('/')
  return idx >= 0 ? lowered.slice(idx + 1) : lowered
}

function mergeProfileModels(primary: ModelPickerOption[], secondary: ModelPickerOption[]): ModelPickerOption[] {
  const seen = new Set(primary.map((model) => modelIdentityKey(model.value)))
  const merged = [...primary]
  for (const model of secondary) {
    const key = modelIdentityKey(model.value)
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(model)
    }
  }
  return merged
}

function sharesModelFamily(a: ModelPickerOption[], b: ModelPickerOption[]): boolean {
  if (a.length === 0 || b.length === 0) return true
  const keys = new Set(a.map((model) => modelIdentityKey(model.value)))
  return b.some((model) => keys.has(modelIdentityKey(model.value)))
}

// Collapse duplicate org profiles in the same provider family (for example two
// Vertex/Gemini org profiles both presenting the Gemini star tab) while keeping
// distinct personal ACP OAuth profiles and disjoint providers intact.
export function dedupeCloudModelProfiles(profiles: CloudModelProfile[]): CloudModelProfile[] {
  const out: CloudModelProfile[] = []
  const byId = new Set<string>()
  const orgByFamily = new Map<string, number>()

  for (const profile of profiles) {
    if (byId.has(profile.profile_id)) continue
    byId.add(profile.profile_id)
    const isUserScope = profile.scope === 'user' || profile.profile_id.startsWith('acp:')
    if (isUserScope) {
      out.push(profile)
      continue
    }
    const provider = profile.provider.trim().toLowerCase()
    const family = canonicalOrgProviderFamily(provider)
    const existingIndex = family ? orgByFamily.get(family) : undefined
    if (existingIndex === undefined) {
      if (family) orgByFamily.set(family, out.length)
      out.push(profile)
      continue
    }
    const existing = out[existingIndex]
    const existingProvider = existing.provider.trim().toLowerCase()
    const sameProvider = provider === existingProvider
    if (!sameProvider && !sharesModelFamily(existing.models ?? [], profile.models ?? [])) {
      out.push(profile)
      continue
    }
    const incomingPriority = providerPriority(provider)
    const existingPriority = providerPriority(existingProvider)
    const preferIncoming =
      incomingPriority > existingPriority ||
      (incomingPriority === existingPriority && (profile.models?.length ?? 0) > (existing.models?.length ?? 0))
    const winner = preferIncoming ? profile : existing
    const loser = preferIncoming ? existing : profile
    out[existingIndex] = sameProvider
      ? { ...winner, models: mergeProfileModels(winner.models ?? [], loser.models ?? []) }
      : winner
  }
  return out
}

function normalizeModelOption(option: RawCloudModelOption): ModelPickerOption | null {
  if (typeof option === 'string') {
    const value = option.trim()
    if (!value) return null
    return {
      value,
      label: formatModelLabel(value),
    }
  }
  if (!option || typeof option !== 'object' || typeof option.value !== 'string' || !option.value.trim()) {
    return null
  }
  const value = option.value.trim()
  const label = formatModelLabel(value, option.label)
  if (!option.reasoning) {
    return { ...option, value, label }
  }
  return {
    ...option,
    value,
    label,
    reasoning: {
      ...option.reasoning,
      status: option.reasoning.status ?? 'ready',
    },
  }
}

function normalizeCloudModelProfile(raw: RawCloudModelProfile): CloudModelProfile {
  const provider = (raw.provider ?? '').trim().toLowerCase()
  const meta = CLOUD_PROVIDER_META[provider]
  const fallbackEffort = raw.default_effort?.trim() ?? ''
  const parsedModels = Array.isArray(raw.models)
    ? raw.models
        .map((item) => normalizeModelOption(item))
        .filter((item): item is ModelPickerOption => item !== null)
    : []
  const defaultModelOpt = raw.default_model ? normalizeModelOption(raw.default_model) : null
  const models: ModelPickerOption[] = parsedModels.length > 0
    ? parsedModels
    : defaultModelOpt
      ? [defaultModelOpt]
      : []
  const defaultModel = raw.default_model?.trim() || models[0]?.value || ''
  const defaultEffort = fallbackEffort || models.find((m) => m.value === defaultModel)?.reasoning?.default_effort || ''
  return {
    ...raw,
    provider,
    display_name: raw.display_name?.trim() || meta?.label || raw.provider || raw.profile_id,
    agent: raw.agent?.trim() || meta?.logoAgent || '',
    default_model: defaultModel,
    default_effort: defaultEffort,
    models,
  }
}

export function cloudProfileToAgentOption(profile: CloudModelProfile): PickerAgentOption {
  const provider = profile.provider.trim().toLowerCase()
  const meta = CLOUD_PROVIDER_META[provider]
  return {
    id: profile.profile_id,
    label: profile.display_name?.trim() || meta?.label || profile.provider || profile.profile_id,
    logoAgent: profile.agent?.trim() || meta?.logoAgent || '',
    provider,
  }
}

export interface ResolvedCloudModelSelection {
  profile?: CloudModelProfile
  agentItems: PickerAgentOption[]
  agents: string[]
  profileId: string
  model: string
  modelSuggestions: ModelPickerOption[]
  effort: string
  effortOptions: ReasoningEffortOption[]
}

export function matchCloudModelProfile(
  profiles: CloudModelProfile[],
  selector?: string,
  fallbackAgent?: string,
): CloudModelProfile | undefined {
  if (profiles.length === 0) return undefined
  const trimmed = selector?.trim() ?? ''
  if (trimmed) {
    const exact = profiles.find((profile) => profile.profile_id === trimmed)
    if (exact) return exact
    const lowered = trimmed.toLowerCase()
    const byProvider = profiles.find((profile) => profile.provider === lowered)
    if (byProvider) return byProvider
    const byAgent = profiles.find((profile) => (profile.agent ?? '').toLowerCase() === lowered)
    if (byAgent) return byAgent
  }
  const agentTrimmed = fallbackAgent?.trim().toLowerCase() ?? ''
  if (agentTrimmed) {
    const byAgent = profiles.find((profile) => (profile.agent ?? '').toLowerCase() === agentTrimmed)
    if (byAgent) return byAgent
  }
  return undefined
}

export function findCloudModelProfile(
  profiles: CloudModelProfile[],
  selector?: string,
  fallbackAgent?: string,
): CloudModelProfile | undefined {
  return matchCloudModelProfile(profiles, selector, fallbackAgent) ?? profiles[0]
}

export function resolveCloudModelSelection(
  profiles: CloudModelProfile[],
  input: { profileId?: string; agent?: string; model?: string; effort?: string } = {},
): ResolvedCloudModelSelection {
  const agentItems = profiles.map(cloudProfileToAgentOption)
  const agents = agentItems.map((item) => item.id)
  const profile = findCloudModelProfile(profiles, input.profileId, input.agent)
  return {
    profile,
    agentItems,
    agents,
    profileId: profile?.profile_id ?? '',
    ...resolveCloudProfileModel(profile, input),
  }
}

export function resolveCloudProfileModel(
  profile: CloudModelProfile | undefined,
  input: { model?: string; effort?: string } = {},
) {
  const modelSuggestions = profile?.models ?? []
  const requestedModel = input.model?.trim() ?? ''
  const storedModelValid = Boolean(
    requestedModel && (modelSuggestions.length === 0 || modelSuggestions.some((option) => option.value === requestedModel)),
  )
  const model = storedModelValid
    ? requestedModel
    : (profile?.default_model || modelSuggestions[0]?.value || requestedModel)
  const selectedSuggestion = modelSuggestionFor(modelSuggestions, model)
  const effortOptions = (selectedSuggestion?.reasoning?.efforts ?? []).map((value) => ({
    value,
    label: reasoningEffortLabel(value, []),
  }))
  const defaultEffort = selectedSuggestion?.reasoning?.default_effort ?? ''
  const requestedEffort = input.effort?.trim() || defaultEffort
  const effort = effortOptions.some((option) => option.value === requestedEffort)
    ? requestedEffort
    : defaultEffort
  return {
    model,
    modelSuggestions,
    effort,
    effortOptions,
  }
}

export async function listCloudModelProfiles(signal?: AbortSignal, workspaceID?: string): Promise<CloudModelProfile[]> {
  try {
    const response = await cloudGet<
      | { models?: RawCloudModelProfile[] | null; profiles?: RawCloudModelProfile[] | null; model_profiles?: RawCloudModelProfile[] | null }
      | RawCloudModelProfile[]
    >('/v1/models', { signal, headers: cloudWorkspaceHeaders(workspaceID) })
    const raw = Array.isArray(response)
      ? response
      : (response.models ?? response.profiles ?? response.model_profiles ?? [])
    return dedupeCloudModelProfiles(raw.filter((item) => Boolean(item?.profile_id)).map(normalizeCloudModelProfile))
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return []
    throw error
  }
}

export const cloudModelProfilesQuery = (account: string, workspaceID?: string) => queryOptions({
  queryKey: keys.cloudModelProfiles(account),
  queryFn: ({ signal }) => listCloudModelProfiles(signal, workspaceID),
  staleTime: 60_000,
  retry: false,
})

export async function listMachines(signal?: AbortSignal, workspaceID?: string): Promise<ConnectedMachine[]> {
  const response = await cloudGet<{ machines?: ConnectedMachine[] | null } | ConnectedMachine[]>('/v1/machines', { signal, headers: cloudWorkspaceHeaders(workspaceID) })
  const items = Array.isArray(response) ? response : (response.machines ?? [])
  return items.map((machine) => ({
    ...machine,
    capabilities: machine.capabilities ?? {},
    folder_grants: machine.folder_grants ?? [],
  }))
}

export const cloudMachinesQuery = (account: string, workspaceID?: string) => queryOptions({
  queryKey: [...keys.cloudMachines, account] as const,
  queryFn: ({ signal }) => listMachines(signal, workspaceID),
  refetchInterval: 15_000,
})

export function cloudThreadToSession(thread: Thread): Session {
  return {
    id: thread.id,
    slug: thread.id,
    title: thread.title,
    status: threadState(thread.status ?? ''),
    error: thread.error,
    source_id: thread.source_id,
    source_type: thread.source_type,
    runtime: 'acp',
    runtime_ref: { type: 'acp', agent: thread.runtime_ref?.agent, execution_mode: thread.runtime_ref?.execution_mode, cwd: thread.runtime_ref?.cwd },
    model_provider: thread.model_profile_id,
    model: thread.model,
    reasoning_effort: thread.reasoning_effort,
    space_id: thread.space_id ?? undefined,
    run_id: thread.run_id || thread.id,
    owner_user_id: thread.owner_user_id,
    backend: 'cloud',
    pinned: thread.pinned,
    archived: thread.archived,
    unread: thread.unread,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
    last_attention_at: thread.last_attention_at || thread.updated_at,
  }
}

export { openCanonicalThreadEvents as openCloudThreadEvents } from '@/lib/api/sse'
