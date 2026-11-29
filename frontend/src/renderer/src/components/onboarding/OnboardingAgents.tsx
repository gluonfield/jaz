import { ChevronDown, CircleCheck, KeyRound, LoaderCircle, Lock, LogIn } from 'lucide-react'
import { useState } from 'react'
import { AgentLogo } from '@/components/acp/AgentLogo'
import { AuthLoginStatus } from '@/components/acp/AuthLoginStatus'
import { SettingsCard } from '@/components/settings/SettingsCard'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { Input } from '@/components/ui/Input'
import { Segmented } from '@/components/ui/Segmented'
import { agentAPIKeyCopy, authProviderLabel, onboardingAgentLabel } from '@/lib/agentLabel'
import { agentInstallation } from '@/lib/agentInstallation'
import type { ACPAuthLogin, ACPAdapterStatus, OnboardingACPProbe } from '@/lib/api/types'
import { localDeviceLabel } from '@/lib/deviceLabel'

export function AgentList({
  probes,
  remote,
  acpKeysByAgent,
  loginJobs,
  loginPending,
  preparePending,
  onPrepare,
  onStartLogin,
  onAPIKeyChange,
}: {
  probes: OnboardingACPProbe[]
  remote: boolean
  acpKeysByAgent: Record<string, string>
  loginJobs: Record<string, ACPAuthLogin>
  loginPending?: string
  preparePending?: string
  onPrepare: (agent: string) => void
  onStartLogin: (agent: string) => void
  onAPIKeyChange: (agent: string, value: string) => void
}) {
  const agentHost = remote ? 'your server' : localDeviceLabel()
  return (
    <>
      <SettingsCard className="divide-y divide-border overflow-hidden">
        {probes.map((probe) => (
          <AgentRow
            key={probe.agent}
            probe={probe}
            agentHost={agentHost}
            apiKeyValue={acpKeysByAgent[probe.agent] ?? ''}
            loginJob={loginJobs[probe.agent]}
            loginPending={loginPending === probe.agent}
            preparePending={preparePending === probe.agent}
            onPrepare={() => onPrepare(probe.agent)}
            onStartLogin={() => onStartLogin(probe.agent)}
            onAPIKeyChange={(value) => onAPIKeyChange(probe.agent, value)}
          />
        ))}
      </SettingsCard>
      <p className="mt-2 flex items-center gap-1.5 px-3 text-[12px] text-ink-3">
        <Lock size={12} className="shrink-0" />
        Logins and keys stay on {agentHost}.
      </p>
    </>
  )
}

type AgentState = 'ready' | 'action' | 'missing' | 'downloading' | 'failed'

export function agentReady(probe: OnboardingACPProbe, keyDraft: string): boolean {
  return probeReady(probe) || (installReady(probe) && Boolean(keyDraft.trim()))
}

function probeReady(probe: OnboardingACPProbe): boolean {
  return installReady(probe) && Boolean(probe.available || probe.api_key_configured)
}

function agentState(probe: OnboardingACPProbe, installPending: boolean): AgentState {
  if (installPending) return 'downloading'
  const setup = installState(probe)
  if (setup !== 'ready') return setup
  if (probeReady(probe)) return 'ready'
  if (!probe.installed) return 'missing'
  return 'action'
}

function installReady(probe: OnboardingACPProbe): boolean {
  return installState(probe) === 'ready'
}

function installState(probe: OnboardingACPProbe): AgentState {
  const state = agentInstallation(probe)?.state
  return state === 'unsupported' ? 'failed' : state ?? 'ready'
}

function installMessage(probe: OnboardingACPProbe): string {
  return agentInstallation(probe)?.message ?? ''
}

function hasManagedInstall(probe: OnboardingACPProbe): boolean {
  return Boolean(probe.managed_adapter || probe.managed_tool)
}

// A row, and what hangs below one, indented to its name.
const ROW = 'flex min-h-11 items-center gap-2.5 px-3'
const BELOW = 'pb-2.5 pl-[46px] pr-3'

function AgentRow({
  probe,
  agentHost,
  apiKeyValue,
  loginJob,
  loginPending,
  preparePending,
  onPrepare,
  onStartLogin,
  onAPIKeyChange,
}: {
  probe: OnboardingACPProbe
  agentHost: string
  apiKeyValue: string
  loginJob?: ACPAuthLogin
  loginPending: boolean
  preparePending: boolean
  onPrepare: () => void
  onStartLogin: () => void
  onAPIKeyChange: (value: string) => void
}) {
  const label = onboardingAgentLabel(probe.agent)
  const apiKeyEnv = probe.api_key?.source_env
  const apiKeyReady = Boolean(probe.api_key_configured || apiKeyValue.trim())
  const state = agentState(probe, preparePending)
  const running = loginPending || loginJob?.status === 'running'
  const canKey = Boolean(apiKeyEnv)
  const canLogin = Boolean(probe.auth_command_available)
  const keyCopy = agentAPIKeyCopy(probe.agent, label, Boolean(probe.api_key_configured))
  const [expanded, setExpanded] = useState(false)
  const [chosen, setChosen] = useState<'login' | 'key'>(apiKeyReady ? 'key' : 'login')
  const method = canKey && !canLogin ? 'key' : !canKey ? 'login' : chosen
  const actionable = state === 'action'
  const downloading = state === 'downloading'
  const canPrepare = hasManagedInstall(probe) && !installReady(probe)
  const progress = downloading ? adapterDownloadPercent(probe.managed_adapter) : undefined
  const companionAppBlocked = Boolean(probe.app_installed && !probe.available && !probe.auth_command_available)
  let detail = ''
  if (companionAppBlocked) {
    detail = `${probe.app_name || authProviderLabel(probe.agent)} is installed on ${agentHost}, but ${label} is not available to Jaz.`
  } else if (state === 'missing' || state === 'failed') {
    detail = installMessage(probe) || probe.reason || ''
  }
  const name = (
    <>
      <span className="grid size-6 shrink-0 place-items-center text-ink">
        <AgentLogo agent={probe.agent} />
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{label}</span>
    </>
  )

  return (
    <div>
      {actionable ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className={`${ROW} w-full cursor-pointer text-left transition-colors duration-150 hover:bg-list-hover`}
        >
          {name}
          <span className="flex shrink-0 items-center gap-1 text-[12px] text-ink-2">
            {canLogin ? 'Sign in' : canKey ? 'Add API key' : 'Setup required'}
            <ChevronDown size={14} className={`transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`} />
          </span>
        </button>
      ) : (
        <div className={ROW}>
          {name}
          {state === 'ready' ? (
            <CircleCheck size={16} aria-label="Connected" className="shrink-0 text-ok" />
          ) : canPrepare ? (
            <Button variant="primary" size="sm" disabled={downloading} onClick={onPrepare}>
              {downloading ? <LoaderCircle size={13} className="animate-spin" /> : null}
              {downloading ? `Downloading${progress === undefined ? '…' : ` ${progress}%`}` : 'Download'}
            </Button>
          ) : (
            <span className="shrink-0 text-[12px] text-ink-3">
              {companionAppBlocked ? `Needs ${label}` : state === 'failed' ? 'Download failed' : 'Not installed'}
            </span>
          )}
        </div>
      )}
      {detail ? <p className={`${BELOW} text-pretty text-[12px] text-ink-3`}>{detail}</p> : null}
      <Collapse open={expanded && actionable}>
        <div className={`${BELOW} flex flex-col items-start gap-2.5`}>
          {canKey && canLogin ? (
            <Segmented
              layoutId={`onboarding-method-${probe.agent}`}
              value={method}
              onChange={setChosen}
              options={[
                { value: 'login', label: 'Sign in', icon: <LogIn size={13} /> },
                { value: 'key', label: 'API key', icon: <KeyRound size={13} /> },
              ]}
            />
          ) : null}

          {method === 'login' ? (
            <>
              {running ? null : (
                <Button variant="primary" disabled={!canLogin} onClick={onStartLogin}>
                  {`Sign in with ${authProviderLabel(probe.agent)}`}
                </Button>
              )}
              {!canLogin && probe.auth_command_reason ? (
                <p className="text-[12px] text-danger">{probe.auth_command_reason}</p>
              ) : null}
              <div className="w-full empty:hidden">
                <AuthLoginStatus job={loginJob} running={running} />
              </div>
            </>
          ) : (
            <>
              {!canLogin && probe.auth_command_reason ? (
                <p className="text-[12px] text-ink-3">
                  Sign-in unavailable: {probe.auth_command_reason}. Use an API key instead.
                </p>
              ) : null}
              <Input
                type="password"
                value={apiKeyValue}
                onChange={(event) => onAPIKeyChange(event.target.value)}
                placeholder={keyCopy.placeholder}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-[12px]"
                aria-label={`${label} API key`}
              />
              <p className="text-[12px] text-ink-3">{keyCopy.description}</p>
            </>
          )}
        </div>
      </Collapse>
    </div>
  )
}

function adapterDownloadPercent(adapter?: ACPAdapterStatus): number | undefined {
  if (!adapter || adapter.state !== 'downloading') return undefined
  return finitePercent(adapter.progress_percent)
    ?? (adapter.bytes_total && adapter.bytes_downloaded !== undefined
      ? finitePercent((adapter.bytes_downloaded / adapter.bytes_total) * 100)
      : undefined)
}

function finitePercent(value?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.max(0, Math.min(100, Math.round(value)))
}
