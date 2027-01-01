import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ChevronDown, CircleAlert, Download, KeyRound, LoaderCircle, LogIn } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ACPInstallProgress } from '@/components/acp/ACPInstallProgress'
import { AgentAvatar } from '@/components/acp/AgentAvatar'
import { AuthLoginStatus } from '@/components/acp/AuthLoginStatus'
import { useACPInstall } from '@/components/acp/useACPInstall'
import { AntigravitySignIn } from '@/components/settings/AntigravitySignIn'
import { SettingsCard } from '@/components/settings/SettingsCard'
import { SettingsSection, useAgentSettingsDraft } from '@/components/settings/agentSettingsShell'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { Input } from '@/components/ui/Input'
import { ModelCombobox } from '@/components/ui/ModelCombobox'
import { Segmented } from '@/components/ui/Segmented'
import { Select } from '@/components/ui/Select'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { Switch } from '@/components/ui/Switch'
import { useToast } from '@/components/ui/toast'
import { agentAPIKeyCopy, agentLabel, authProviderLabel } from '@/lib/agentLabel'
import { agentInstallation } from '@/lib/agentInstallation'
import {
  acpAgentEnableable,
  acpAgentEnabled,
  acpProviderUsesNativeAuth,
  acpUsesModelProvider,
  modelProviderConnected,
  modelProviderRequiresKey,
  normalizeACPAgentEnabled,
  normalizeACPAgentsEnabled,
  selectableACPModelProviders,
  selectedACPModelProvider,
  visibleACPAgent,
} from '@/lib/agentRuntimes'
import { cloneAgentSettings } from '@/lib/agentSettings'
import { disconnectACPAuth, startACPAuthLogin } from '@/lib/api/settings'
import type {
  ACPAgentAuthStatus,
  ACPAuthLogin,
  ACPGoogleCloudLogin,
  AgentSettings as AgentSettingsData,
  ModelProviderOption,
} from '@/lib/api/types'
import { useExperimentalFeatures } from '@/lib/experimentalFeatures'
import { useACPLoginPolling } from '@/lib/hooks/useACPLoginPolling'
import { useModelReasoningState } from '@/lib/modelReasoning'
import { keys } from '@/lib/query/keys'

const rowControlClass = 'w-full md:w-[320px]'
type ACPAuthDraft = AgentSettingsData['acp'][string]['auth']
const emptyACPAgent: AgentSettingsData['acp'][string] = {
  enabled: false,
  model_provider: '',
  model: '',
  reasoning_effort: '',
  auth: { mode: 'auto', path: '' },
}

// Returns a clone with one ACP agent turned on — used when a sign-in or API key
// connects an agent, so it becomes usable without a separate toggle.
function withEnabledAgent(settings: AgentSettingsData, agent: string): AgentSettingsData {
  const next = cloneAgentSettings(settings)
  const current = next.acp[agent]
  if (current) next.acp[agent] = { ...current, enabled: true }
  return next
}

function withLoginAuth(settings: AgentSettingsData, agent: string): AgentSettingsData {
  if (agent === 'grok') return settings
  const next = cloneAgentSettings(settings)
  const current = next.acp[agent]
  if (current) next.acp[agent] = { ...current, auth: loginAuth(agent, current.auth) }
  return next
}

function loginAuth(agent: string, current: ACPAuthDraft): ACPAuthDraft {
  if (agent === 'antigravity' || agent === 'muse' || agent === 'copilot') return { mode: 'existing_cli' }
  if (agent === 'grok' || current?.mode === 'jaz_profile') return current
  return { mode: 'jaz_profile', path: '' }
}

function hasInvalidACPProvider(settings: AgentSettingsData): boolean {
  return settings.agents.some((agent) => {
    if (!acpUsesModelProvider(settings, agent)) return false
    const current = settings.acp[agent]
    if (!acpAgentEnabled(settings, agent)) return false
    return (current?.model ?? '').trim() === ''
      && !acpProviderUsesNativeAuth(settings, agent, current.model_provider)
  })
}

export function ACPAgentsSettings({ onOpenProviders }: { onOpenProviders: () => void }) {
  const experimental = useExperimentalFeatures()
  const { install, pending } = useACPInstall()
  const { settings, draft, setDraft, applyDisconnect, save, dirty } = useAgentSettingsDraft('agent settings', pending.length > 0)
  // This screen owns extra mutations (sign-in, disconnect) beyond the shared save.
  const queryClient = useQueryClient()
  const toast = useToast()
  const connectAgent = (agent: string) => {
    if (draft?.acp[agent]) {
      save.mutate(withEnabledAgent(withLoginAuth(draft, agent), agent))
    } else {
      queryClient.invalidateQueries({ queryKey: keys.agentSettings })
    }
    queryClient.invalidateQueries({ queryKey: keys.acpAgents })
    queryClient.invalidateQueries({ queryKey: keys.acpAgentModels(agent) })
  }

  // A finished sign-in connects the agent: turn it on and persist so it works
  // right away (matching onboarding, no extra Enabled toggle). The hook reads
  // this through a ref, so `draft`/`save` are always current here.
  const { loginJobs, trackLoginJob, forgetLoginJob } = useACPLoginPolling((job) => {
    if (job.status === 'succeeded') {
      connectAgent(job.agent)
      return
    }
    queryClient.invalidateQueries({ queryKey: keys.agentSettings })
    queryClient.invalidateQueries({ queryKey: keys.acpAgents })
  })

  const login = useMutation({
    mutationFn: ({ agent, auth, googleCloud }: {
      agent: string
      auth?: ACPAuthDraft
      googleCloud?: ACPGoogleCloudLogin
    }) => startACPAuthLogin(agent, auth, googleCloud),
    onSuccess: (job) => {
      trackLoginJob(job)
      toast(`Started ${authProviderLabel(job.agent)} sign-in`)
    },
    onError: (error: Error) => toast(`Couldn't start sign-in: ${error.message}`, 'danger'),
  })

  const disconnect = useMutation({
    mutationFn: (agent: string) => disconnectACPAuth(agent),
    onSuccess: async (result, agent) => {
      forgetLoginJob(agent)
      await applyDisconnect(agent, result)
      toast(`Disconnected ${authProviderLabel(agent)}`)
    },
    onSettled: (_, __, agent) => {
      queryClient.invalidateQueries({ queryKey: keys.agentSettings })
      queryClient.invalidateQueries({ queryKey: keys.acpAgents })
      queryClient.invalidateQueries({ queryKey: keys.acpAgentModels(agent) })
    },
    onError: (error: Error) => toast(`Couldn't disconnect: ${error.message}`, 'danger'),
  })

  const invalid = draft ? hasInvalidACPProvider(draft) : true
  const canSave = draft != null && !invalid && dirty && !save.isPending

  return (
    <SettingsSection
      title="Agents (ACP)"
      description="Configure ACP agents, auth, and per-agent defaults."
      canSave={canSave}
      saving={save.isPending}
      onSave={() => draft && save.mutate(normalizeACPAgentsEnabled(draft))}
    >
      {settings.isLoadingError ? (
        <p className="py-2 text-[13px] text-danger">{settings.error.message}</p>
      ) : settings.isPending || !draft ? (
        <SkeletonRows count={3} />
      ) : (
        <div className="flex flex-col gap-3">
          {draft.agents.filter((agent) => visibleACPAgent(agent, experimental)).map((agent) => (
            <ACPAgentRow
              key={agent}
              agent={agent}
              settings={draft}
              persistedSettings={settings.data}
              disabled={save.isPending}
              loginJob={loginJobs[agent]}
              loginPending={login.isPending && login.variables?.agent === agent}
              disconnecting={disconnect.isPending && disconnect.variables === agent}
              installing={pending.includes(agent)}
              onInstall={() => install(agent)}
              onStartLogin={(auth, googleCloud) =>
                login.mutate({ agent, auth: loginAuth(agent, auth), googleCloud })
              }
              onDisconnect={() => disconnect.mutate(agent)}
              onOpenProviders={onOpenProviders}
              onChange={setDraft}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  )
}

function ACPAgentRow({
  agent,
  settings,
  persistedSettings,
  disabled,
  loginJob,
  loginPending,
  disconnecting,
  installing,
  onInstall,
  onStartLogin,
  onDisconnect,
  onOpenProviders,
  onChange,
}: {
  agent: string
  settings: AgentSettingsData
  persistedSettings: AgentSettingsData
  disabled: boolean
  loginJob?: ACPAuthLogin
  loginPending: boolean
  disconnecting: boolean
  installing: boolean
  onInstall: () => void
  onStartLogin: (auth: ACPAuthDraft, googleCloud?: ACPGoogleCloudLogin) => void
  onDisconnect: () => void
  onOpenProviders: () => void
  onChange: (settings: AgentSettingsData) => void
}) {
  const current = settings.acp[agent] ?? emptyACPAgent
  const authStatus = settings.acp_auth?.[agent]
  const installation = agentInstallation(authStatus)
  const installationRunning = installing || installation?.state === 'downloading'
  const options = settings.acp_options?.[agent]
  const supportsAuth = options?.supports_auth ?? true
  const usesModelProvider = acpUsesModelProvider(settings, agent)
  const providerOptions = selectableACPModelProviders(settings, agent)
  const selectedProvider = selectedACPModelProvider(settings, agent)
  const selectedProviderNativeAuth = acpProviderUsesNativeAuth(settings, agent, current.model_provider)
  const showAuthPanel = supportsAuth
    ? !usesModelProvider || selectedProviderNativeAuth
    : Boolean(authStatus?.api_key?.source_env)
  const providerReady = acpAgentEnableable(settings, agent)
  const checkingConnection = !installation && authStatus?.checking
  const enableDescription = installation
    ? installation.message || 'Installation required.'
    : checkingConnection
      ? 'Checking connection…'
      : authStatus?.authenticated && authStatus.ready === false
      ? (authStatus.reason ?? `Sign in with ${authProviderLabel(agent)} again.`)
      : selectedProviderNativeAuth || (supportsAuth && !usesModelProvider)
        ? authStatus?.api_key?.source_env
          ? `Connect ${authProviderLabel(agent)} or add an API key before enabling.`
	          : (agent === 'antigravity' || authStatus?.login_command_available === false) && authStatus?.reason
            ? authStatus.reason
            : `Connect ${authProviderLabel(agent)} before enabling.`
        : usesModelProvider && selectedProvider
          ? `Connect ${selectedProvider.label} in Model Providers before enabling.`
          : 'Select a provider before enabling.'
  const [expanded, setExpanded] = useState(false)
  const reasoningModel = (current.model ?? '').trim() || selectedProvider?.default_model || ''
  const reasoningEffort = current.reasoning_effort ?? ''
  const {
    modelSuggestions,
    modelsLoading,
    modelsReady,
    defaultModel,
    modelsError,
    reasoningOptions,
    reasoningForModel,
  } = useModelReasoningState({
    settings: persistedSettings,
    agent,
    model: reasoningModel,
    reasoningEffort,
    provider: current.model_provider,
    settingsMode: true,
  })
  const update = useCallback((next: Partial<typeof current>) => {
    const value = { ...current, ...next }
    const nextSettings = {
      ...settings,
      acp: {
        ...settings.acp,
        [agent]: value,
      },
    }
    onChange(normalizeACPAgentEnabled(nextSettings, agent))
  }, [agent, current, onChange, settings])
  return (
    <SettingsCard className="overflow-hidden">
      {/* Collapsed header: the whole row toggles expand; the Switch stays live so
          an agent can be enabled/disabled without opening its details. */}
      <div className="group flex items-center gap-3 pr-3 transition-colors duration-150 hover:bg-surface-2/50 focus-within:bg-surface-2/50">
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${agentLabel(agent)}`}
          className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-3 text-left"
        >
          <ChevronDown
            size={15}
            className={`shrink-0 text-ink-3 transition-transform duration-150 group-hover:text-ink ${expanded ? '' : '-rotate-90'}`}
          />
          <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-bg text-ink">
            <AgentAvatar agent={agent} size={18} />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium text-ink" title={agent}>
              {agentLabel(agent)}
            </span>
            {/* An enabled agent is self-evidently connected, so only surface the
                actionable hint when it can't be enabled yet. */}
            {providerReady || installationRunning ? null : (
              <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[12px] text-ink-3">
                {checkingConnection
                  ? <LoaderCircle size={12} className="shrink-0 animate-spin" />
                  : <CircleAlert size={12} className="shrink-0 text-accent" />}
                <span className="truncate">{enableDescription}</span>
              </span>
            )}
          </span>
        </button>
        <Switch
          checked={current.enabled}
          disabled={disabled || (!current.enabled && !providerReady)}
          onChange={(enabled) => update({ enabled })}
          aria-label={`Enable ${agentLabel(agent)}`}
        />
      </div>

      {installationRunning ? (
        <div className="border-t border-border/70 px-3 py-2.5">
          <ACPInstallProgress agent={agentLabel(agent)} installation={installation} />
        </div>
      ) : null}
      <Collapse open={expanded}>
        {installationRunning ? null : installation ? (
          <div className="flex flex-col items-start gap-2 border-t border-border/70 px-3 py-2.5">
            <Button
              variant="primary"
              size="md"
              disabled={disabled || installation.state === 'unsupported'}
              onClick={onInstall}
            >
              <Download size={14} />
              {installation.state === 'failed' ? 'Retry installation' : 'Download and Install'}
            </Button>
            {installation.message ? <p className="text-[12px] text-ink-3">{installation.message}</p> : null}
          </div>
        ) : showAuthPanel ? (
          <div className="border-t border-border/70 px-3 py-2.5">
            {/* Auth is never gated by the Enabled toggle: you must be able to connect
                an agent you skipped in onboarding. Connecting it turns it on.
                Provider-backed agents inherit their key from the linked Model
                Provider, so they show a read-only connection status instead. */}
            <AgentAuthPanel
              agent={agent}
              disabled={disabled}
              status={authStatus}
              apiKeyValue={settings.acp_keys?.[agent] ?? ''}
              loginJob={loginJob}
              loginPending={loginPending}
              disconnecting={disconnecting}
              onStartLogin={(googleCloud) => onStartLogin(current.auth, googleCloud)}
              onDisconnect={onDisconnect}
              onAPIKeyChange={(value) =>
                onChange({
                  ...settings,
                  acp: supportsAuth && value.trim() ? { ...settings.acp, [agent]: { ...current, enabled: true } } : settings.acp,
                  acp_keys: { ...settings.acp_keys, [agent]: value },
                })
              }
            />
          </div>
        ) : null}

        {usesModelProvider ? (
          <>
            <SettingsRow title="Provider" description="API provider used for this ACP client.">
              <Select
                value={current.model_provider ?? ''}
                options={providerOptions.map((provider) => ({
                  value: provider.id,
                  label: provider.label,
                  description: provider.base_url,
                }))}
                disabled={disabled}
                onChange={(model_provider) => {
                  const nextProvider = providerOptions.find((provider) => provider.id === model_provider)
                  const model =
                    (current.model ?? '').trim() === '' ||
                    current.model === selectedProvider?.default_model
                      ? (nextProvider?.default_model ?? '')
                      : current.model
                  update({ model_provider, model })
                }}
                aria-label={`${agentLabel(agent)} provider`}
                className={rowControlClass}
              />
            </SettingsRow>
            {selectedProviderNativeAuth ? null : (
              <div className="border-t border-border/70 px-3 py-2.5">
                <ProviderConnectionStrip provider={selectedProvider} onOpenProviders={onOpenProviders} />
              </div>
            )}
          </>
        ) : null}

        <SettingsRow title="Model" description={modelsLoading ? 'Loading models…' : modelsError || 'Model copied into new threads for this client.'}>
          <ModelCombobox
            value={current.model ?? ''}
            suggestions={modelSuggestions}
            allowDefault={!usesModelProvider || selectedProviderNativeAuth}
            placeholder={defaultModel ? `Default: ${defaultModel}` : 'Default'}
            disabled={disabled || !modelsReady}
            onChange={(model) => {
              const nextReasoning = reasoningForModel(model, reasoningEffort)
              update({
                model,
                reasoning_effort: !model || nextReasoning.supported ? reasoningEffort : '',
              })
            }}
            aria-label={`${agentLabel(agent)} model`}
            className={rowControlClass}
          />
        </SettingsRow>

        {/* Show only when the model has an effort to choose beyond "None". */}
        {reasoningOptions.some((option) => option.value !== '') ? (
          <SettingsRow title="Reasoning" description="Reasoning effort copied into new threads.">
            <Select
              value={reasoningEffort}
              options={reasoningOptions}
              disabled={disabled}
              onChange={(reasoning_effort) => update({
                model: current.model || (reasoning_effort ? defaultModel : '') || '',
                reasoning_effort,
              })}
              aria-label={`${agentLabel(agent)} reasoning effort`}
              className={rowControlClass}
            />
          </SettingsRow>
        ) : null}
      </Collapse>
    </SettingsCard>
  )
}

function AgentAuthPanel({
  agent,
  disabled,
  status,
  apiKeyValue,
  loginJob,
  loginPending,
  disconnecting,
  onStartLogin,
  onDisconnect,
  onAPIKeyChange,
}: {
  agent: string
  disabled: boolean
  status?: ACPAgentAuthStatus
  apiKeyValue: string
  loginJob?: ACPAuthLogin
  loginPending: boolean
  disconnecting: boolean
  onStartLogin: (googleCloud?: ACPGoogleCloudLogin) => void
  onDisconnect: () => void
  onAPIKeyChange: (value: string) => void
}) {
  const canKey = Boolean(status?.api_key?.source_env)
  const canLogin = Boolean(status?.login_command && status.login_command_available)
  const keyCopy = agentAPIKeyCopy(agent, authProviderLabel(agent), Boolean(status?.api_key_configured))
  const hasDraftKey = apiKeyValue.trim().length > 0
  const running = loginPending || loginJob?.status === 'running'
  const [method, setMethod] = useState<'login' | 'key'>(
    canKey && (!canLogin || hasDraftKey || status?.api_key_configured) ? 'key' : 'login',
  )
  useEffect(() => {
    if (canKey && !canLogin && method === 'login') setMethod('key')
  }, [canKey, canLogin, method])

  if (status?.checking && !running) {
    return <p role="status" className="text-[12px] text-ink-2">Checking connection…</p>
  }

  const keyField = (label: string, placeholder: string, className: string) => (
    <Input
      type="password"
      value={apiKeyValue}
      disabled={disabled}
      onChange={(event) => onAPIKeyChange(event.target.value)}
      placeholder={placeholder}
      autoComplete="off"
      spellCheck={false}
      className={className}
      aria-label={label}
    />
  )
  if (status?.api_key?.target_env === 'GEMINI_API_KEY') {
    const label = 'Gemini API key'
    const placeholder = status.api_key_configured ? 'Key saved · paste to replace' : 'Paste a Gemini API key'
    return (
      <SettingsRow title={label} description="Jaz uses an API key for Gemini. Choose Antigravity to use your Google sign-in.">
        {keyField(label, placeholder, rowControlClass)}
      </SettingsRow>
    )
  }

  const connected = status?.authenticated && !(agent === 'antigravity' && running)
  if (connected && status.ready === false) {
    return (
      <div className="flex flex-col gap-2 rounded-control bg-bg px-3 py-2.5">
        <div className="flex items-start gap-2 text-[13px] text-ink">
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-accent" />
          <div className="min-w-0">
            <p className="font-medium">Account connected, setup incomplete</p>
            <p className="mt-0.5 text-[12px] text-ink-3">
              {status.reason ?? `Sign in with ${authProviderLabel(agent)} again.`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canLogin && !running ? (
            <Button variant="primary" size="md" disabled={disabled} onClick={() => onStartLogin()}>
              <LogIn size={14} />
              Sign in again
            </Button>
          ) : null}
          {!status.manual_disconnect ? (
            <Button variant="ghost" size="sm" disabled={disabled || disconnecting} onClick={onDisconnect}>
              {disconnecting ? <LoaderCircle size={13} className="animate-spin" /> : null}
              Disconnect
            </Button>
          ) : null}
        </div>
        {status.manual_disconnect ? <p className="text-[12px] text-ink-3">{status.manual_disconnect}</p> : null}
        <AuthLoginStatus job={loginJob} running={running} />
      </div>
    )
  }

  if (connected) {
    const viaKey = status.auth_kind === 'api_key'
    const noKey = status.auth_kind === 'none'
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-control bg-bg px-3 py-2.5">
        <span className="flex min-w-0 items-center gap-2 text-[13px] text-ink">
          <CheckCircle2 size={16} className="shrink-0 text-primary" />
          {noKey
            ? 'No provider key required'
            : viaKey
              ? keyCopy.connected
              : `Connected with your ${authProviderLabel(agent)} account`}
        </span>
        {status.manual_disconnect && canLogin && !running ? (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onStartLogin()}>
            Sign in again
          </Button>
        ) : null}
        {noKey || status.manual_disconnect ? null : (
          <Button variant="ghost" size="sm" disabled={disabled || disconnecting} onClick={onDisconnect}>
            {disconnecting ? <LoaderCircle size={13} className="animate-spin" /> : null}
            Disconnect
          </Button>
        )}
        {status.manual_disconnect || loginJob?.status === 'failed' ? (
          <div className="w-full">
            {status.manual_disconnect ? <p className="text-[12px] text-ink-3">{status.manual_disconnect}</p> : null}
            <AuthLoginStatus job={loginJob} running={running} />
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2.5">
      {canKey ? (
        canLogin ? (
          <Segmented
            layoutId={`settings-auth-${agent}`}
            value={method}
            onChange={setMethod}
            disabled={disabled}
            options={[
              { value: 'login', label: 'Sign in', icon: <LogIn size={13} /> },
              { value: 'key', label: 'API key', icon: <KeyRound size={13} /> },
            ]}
          />
        ) : null
      ) : null}

      {(method === 'login' && canLogin) || !canKey ? (
        <div className="flex flex-col items-start gap-2">
          {agent === 'antigravity' ? (
            <AntigravitySignIn disabled={disabled || !canLogin || running} onStartLogin={onStartLogin} />
          ) : running ? null : (
            <Button variant="primary" size="md" disabled={disabled || !canLogin} onClick={() => onStartLogin()}>
              <LogIn size={14} />
              {`Sign in with ${authProviderLabel(agent)}`}
            </Button>
          )}
          {!canLogin && (status?.login_command_reason || status?.reason) ? (
            <p className="text-[12px] text-ink-3">{status.login_command_reason || status.reason}</p>
          ) : null}
          <div className="w-full">
            <AuthLoginStatus job={loginJob} running={running} />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {keyField(`${agentLabel(agent)} API key`, keyCopy.placeholder, 'h-8 rounded-full bg-bg px-3 py-0 font-mono text-[12px]')}
          <p className="text-[12px] text-ink-3">
            {keyCopy.description}
          </p>
        </div>
      )}
    </div>
  )
}

// Provider-backed agents inherit their key from the linked Model Provider, so the
// ACP screen never edits a key here — it shows the provider's connection status and
// sends the user to Model Providers to manage the key.
function ProviderConnectionStrip({
  provider,
  onOpenProviders,
}: {
  provider?: ModelProviderOption
  onOpenProviders: () => void
}) {
  const connected = provider ? modelProviderConnected(provider) : false
  const needsKey = provider ? modelProviderRequiresKey(provider) : false
  const label = provider?.label ?? 'this provider'
  return (
    <div className="flex flex-col gap-2 rounded-control bg-bg px-3 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2 text-[13px] text-ink">
          {connected ? (
            <CheckCircle2 size={16} className="shrink-0 text-primary" />
          ) : (
            <CircleAlert size={16} className="shrink-0 text-accent" />
          )}
          <span className="min-w-0 truncate">
            {!provider
              ? 'Select a provider above'
              : connected
                ? `Connected via ${label}`
                : `${label} isn’t connected yet`}
          </span>
        </span>
        <Button variant="ghost" size="sm" onClick={onOpenProviders}>
          Model Providers
        </Button>
      </div>
      <p className="text-[12px] text-ink-3">
        {!provider
          ? 'Pick a provider to see its connection status.'
          : !needsKey
            ? `${label} needs no API key.`
            : connected
              ? 'API key is inherited from the linked provider — manage it in Model Providers.'
              : 'Add this provider’s API key in Model Providers; this agent inherits it.'}
      </p>
    </div>
  )
}

function SettingsRow({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <div className="grid grid-cols-1 gap-2 border-t border-border/70 px-3 py-2.5 first:border-t-0 md:grid-cols-[minmax(0,1fr)_minmax(220px,320px)] md:items-center">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-[12px] text-ink-3">{description}</p>
      </div>
      <div className="min-w-0 md:justify-self-end">{children}</div>
    </div>
  )
}
