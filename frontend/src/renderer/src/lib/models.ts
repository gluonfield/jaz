import { queryOptions, useQuery } from '@tanstack/react-query'
import { acpProviderUsesNativeAuth, acpUsesModelProvider } from './agentRuntimes'
import { get, isCloudApiSession } from './api/client'
import { agentSettingsQuery } from './api/settings'
import { keys } from '@/lib/query/keys'
import type { AgentSettings, ModelCatalogEntry, Session } from './api/types'
import { formatModelLabel, modelSuggestionFor, type ModelSuggestion } from '@/lib/modelSuggestion'

export {
  filterModelSuggestions,
  modelSuggestionFor,
  modelSuggestionLabel,
  type ModelPricing,
  type ModelSuggestion,
} from './modelSuggestion'

export function acpAgentModelSuggestions(
  settings: AgentSettings | undefined,
  agent: string,
): ModelSuggestion[] {
  return modelSuggestionsFromCatalog(settings?.acp_options?.[agent]?.models ?? [])
}

function usageCatalogEntry(
  model: { agent?: string; model?: string },
  settings?: AgentSettings,
): Pick<ModelSuggestion, 'label' | 'openRouterId'> | undefined {
  const raw = model.model?.trim() ?? ''
  const current = modelSuggestionFor(acpAgentModelSuggestions(settings, model.agent ?? ''), raw)
  if (current?.openRouterId) return current
  // Account catalogs can omit pricing IDs or stop listing a previously used model.
  const direct = raw.replace(/^openrouter\//, '')
  const slug = direct.replace(/^openai\//, '').match(/^gpt-\d[\w.:-]*/i)?.[0]
  if (slug && (model.agent === 'codex' || direct.startsWith('openai/'))) {
    return { label: current?.label || formatModelLabel(slug), openRouterId: `openai/${slug}` }
  }
  const anthropicId = direct.toLowerCase()
  const claude = anthropicId.match(/^(?:anthropic\/)?(claude-(?:opus|sonnet|haiku|fable)-\d+)(?:[.-](\d{1,2}))?(?:[-@]\d{8})?(?:\[1m\])?$/)
  if (claude && (model.agent === 'claude' || anthropicId.startsWith('anthropic/'))) {
    const [, family, minor] = claude
    const slug = minor ? `${family}.${minor}` : family
    return { label: current?.label || formatModelLabel(slug), openRouterId: `anthropic/${slug}` }
  }
  return current
}

export function pricingIdForUsage(
  model: { agent?: string; model?: string },
  settings?: AgentSettings,
): string | null {
  const openRouterId = usageCatalogEntry(model, settings)?.openRouterId
  if (openRouterId) return openRouterId
  const raw = model.model?.trim() ?? ''
  if (!raw) return null
  const direct = raw.replace(/^openrouter\//, '')
  return direct.includes('/') ? direct : null
}

export function usageModelLabel(
  model: { agent?: string; model?: string },
  settings?: AgentSettings,
): string {
  return usageCatalogEntry(model, settings)?.label || model.model?.trim() || 'Unknown model'
}

export function modelCatalogQuery(agent: string, provider: string | undefined, settings: AgentSettings | undefined) {
  const providerCatalog = provider && (!agent || acpUsesModelProvider(settings, agent))
    && !acpProviderUsesNativeAuth(settings, agent, provider)
  const encodedAgent = encodeURIComponent(agent)
  const query = encodedAgent ? `?agent=${encodedAgent}` : ''
  const path = providerCatalog
    ? `/v1/model-providers/${encodeURIComponent(provider)}/models${query}`
    : `/v1/acp/agents/${encodedAgent}/models`
  return queryOptions({
    queryKey: providerCatalog ? keys.modelProviderModels(provider, agent) : keys.acpAgentModels(agent),
    queryFn: async () => {
      const body = await get<{ models?: ModelCatalogEntry[]; default_model?: string }>(path)
      return { models: modelSuggestionsFromCatalog(body.models ?? []), defaultModel: body.default_model }
    },
    staleTime: providerCatalog ? 60 * 60 * 1000 : 60_000,
    gcTime: Infinity,
    retry: providerCatalog ? 5 : false,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 30_000),
  })
}

export const openRouterModelsQuery = modelCatalogQuery('', 'openrouter', undefined)

function modelSuggestionsFromCatalog(models: ModelCatalogEntry[]): ModelSuggestion[] {
  return models.map((model) => ({
    value: model.value,
    label: model.group ? formatModelLabel(model.value, model.label) : model.label,
    group: model.group,
    unavailable: model.unavailable,
    aliases: model.aliases ? [...model.aliases] : undefined,
    description: model.description,
    contextLength: model.context_length || undefined,
    pricing: model.pricing
      ? {
          input: model.pricing.input,
          output: model.pricing.output,
          cacheRead: model.pricing.cache_read,
          cacheWrite: model.pricing.cache_write,
        }
      : undefined,
    openRouterId: model.openrouter_id,
    reasoning: {
      ...model.reasoning,
      efforts: model.reasoning.efforts ? [...model.reasoning.efforts] : undefined,
    },
  }))
}

// Context window for a session, by precedence: the runtime-reported size
// (ACP usage_update), then an explicit provider catalog value. Unknown native
// metadata stays unknown; null hides the capacity readout.
export function useContextWindow(session: Session): number | null {
  const usage = session.usage
  const hasTokens = Boolean(
    usage &&
      ((usage.input_tokens ?? 0) > 0 ||
        (usage.output_tokens ?? 0) > 0 ||
        (usage.cached_input_tokens ?? 0) > 0 ||
        (usage.cached_write_tokens ?? 0) > 0 ||
        (usage.context_tokens ?? 0) > 0),
  )
  const isCloud = session.backend === 'cloud' || isCloudApiSession()
  const agent = session.runtime_ref?.agent
  const settings = useQuery({ ...agentSettingsQuery, enabled: !isCloud })
  const wantsOpenRouter =
    !isCloud &&
    hasTokens &&
    !usage?.context_window_tokens &&
    session.model_provider === 'openrouter' &&
    !!session.model
  const openRouter = useQuery({ ...openRouterModelsQuery, enabled: wantsOpenRouter })

  if (usage?.context_window_tokens) return usage.context_window_tokens
  const known = (agent ? acpAgentModelSuggestions(settings.data, agent) : [])
    .concat(wantsOpenRouter ? (openRouter.data?.models ?? []) : [])
    .find((m) => m.value === session.model)
  return known?.contextLength ?? null
}
