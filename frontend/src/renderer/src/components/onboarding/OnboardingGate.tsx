import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { SYSTEM_PERMISSIONS } from '@shared/systemPermissions'
import { HorizonBelow, HorizonStatus, useHorizonUp } from '@/components/launch/Horizon'
import { SettingsCard } from '@/components/settings/SettingsCard'
import { SystemPermissionRows } from '@/components/settings/SystemPermissionRows'
import { useToast } from '@/components/ui/toast'
import { authProviderLabel } from '@/lib/agentLabel'
import { completeOnboarding, onboardingQuery, onboardingStateQuery } from '@/lib/api/onboarding'
import { cloneAgentSettings, compactKeys } from '@/lib/agentSettings'
import { prepareACPAgent, startACPAuthLogin } from '@/lib/api/settings'
import type { ACPAgentAuth, AgentSettings, OnboardingStatus } from '@/lib/api/types'
import { disconnectBackend, isLocalBackendUrl, useConnection, useIsCloud } from '@/lib/connection'
import { clientRuntime } from '@/lib/clientRuntime'
import { devPreview } from '@/lib/devPreview'
import { useACPLoginPolling } from '@/lib/hooks/useACPLoginPolling'
import { selectableACPAgent } from '@/lib/agentRuntimes'
import { keys } from '@/lib/query/keys'
import { AgentList, agentReady } from './OnboardingAgents'
import { BotTeam } from './OnboardingBots'
import { ConnectionsList } from './OnboardingConnections'
import { Personalize, STEPS, type SetupStep } from './OnboardingSlides'
import { OnboardingFooter, OnboardingStage } from './OnboardingStage'

const MEMORY_AGENT_PRIORITY = ['codex', 'claude', 'kimi', 'opencode', 'antigravity', 'grok']

// Granting Screen Recording makes macOS restart Jaz, so setup resumes on the
// step it left.
const STEP_KEY = 'jaz.onboarding.step'

function savedStep(): SetupStep {
  const value = window.localStorage.getItem(STEP_KEY)
  return STEPS.find((step) => step === value) ?? STEPS[0]
}

// `?onboarding` pins the gate open so the flow can be iterated in a browser
// against a live, already-onboarded backend.
const onboardingPreview = devPreview('onboarding') !== null

export function OnboardingGate({ children }: { children: ReactNode }) {
  const isCloud = useIsCloud()
  const [preview, setPreview] = useState(onboardingPreview)
  const skipOnboarding = clientRuntime.windowKind === 'board' || isCloud || !clientRuntime.capabilities.localBackend
  const state = useQuery({ ...onboardingStateQuery, enabled: !preview && !skipOnboarding })
  const loadFull = !skipOnboarding && (preview || state.data?.completed === false || state.isError)
  const onboarding = useQuery({ ...onboardingQuery, enabled: loadFull })
  // The preview pin is one-shot: finishing the flow releases it so "Launch
  // jaz" hands over to the app exactly like a real first run.
  const completed = !preview && (state.data?.completed === true || onboarding.data?.completed === true)

  if (skipOnboarding) return <>{children}</>
  if (completed) return <>{children}</>
  // The launch stage's line stays up while this loads; setup then opens out
  // of it as a card.
  return (
    <OnboardingShell onDisconnect={disconnectBackend}>
      {(!preview && state.isPending) || onboarding.isPending ? (
        <HorizonStatus>Opening jaz…</HorizonStatus>
      ) : onboarding.isError ? (
        <HorizonBelow>
          <StatusBlock
            icon={<AlertCircle size={16} />}
            title="Couldn't load onboarding"
            text={onboarding.error.message}
          />
        </HorizonBelow>
      ) : onboarding.data ? (
        <OnboardingScreen
          status={onboarding.data}
          onRefresh={() => void onboarding.refetch()}
          onFinished={() => setPreview(false)}
        />
      ) : null}
    </OnboardingShell>
  )
}

function OnboardingScreen({
  status,
  onRefresh,
  onFinished,
}: {
  status: OnboardingStatus
  onRefresh: () => void
  onFinished: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const connection = useConnection()
  const remote = !isLocalBackendUrl(connection.url)
  const [step, setStep] = useState(savedStep)
  const [draft, setDraft] = useState(() => draftFromStatus(status))
  const [acpKeysByAgent, setACPKeysByAgent] = useState<Record<string, string>>({})
  const [memoryEnabled, setMemoryEnabled] = useState(status.memory?.enabled ?? true)
  const onboardingProbes = useMemo(() => status.acp.filter((probe) => selectableACPAgent(probe.agent)), [status.acp])
  const adapterPreparing = onboardingProbes.some(
    (probe) =>
      probe.checking === true ||
      probe.managed_adapter?.state === 'downloading' ||
      probe.managed_tool?.state === 'downloading',
  )

  useEffect(() => {
    setDraft(draftFromStatus(status))
  }, [status])

  useEffect(() => {
    window.localStorage.setItem(STEP_KEY, step)
  }, [step])

  const { loginJobs, trackLoginJob } = useACPLoginPolling(() => {
    queryClient.invalidateQueries({ queryKey: keys.onboarding })
    queryClient.invalidateQueries({ queryKey: keys.agentSettings })
    queryClient.invalidateQueries({ queryKey: keys.acpAgents })
  })

  const readyAgentNames = useMemo(
    () =>
      orderedMemoryAgents(
        onboardingProbes
          .filter((probe) => agentReady(probe, acpKeysByAgent[probe.agent] ?? ''))
          .map((probe) => probe.agent),
      ),
    [onboardingProbes, acpKeysByAgent],
  )
  const readyAgents = useMemo(() => new Set(readyAgentNames), [readyAgentNames])
  const canContinue = readyAgentNames.length > 0
  const position = STEPS.indexOf(step)

  useEffect(() => {
    setMemoryEnabled(status.memory?.enabled ?? true)
  }, [status.memory?.enabled])

  useEffect(() => {
    if (!canContinue && position > STEPS.indexOf('agents')) setStep('agents')
  }, [canContinue, position])

  useEffect(() => {
    if (!adapterPreparing) return
    const timer = window.setInterval(onRefresh, 1500)
    return () => window.clearInterval(timer)
  }, [adapterPreparing, onRefresh])

  const login = useMutation({
    mutationFn: ({ agent, auth }: { agent: string; auth?: ACPAgentAuth }) => startACPAuthLogin(agent, auth),
    onSuccess: (job) => {
      trackLoginJob(job)
      toast(`Started ${authProviderLabel(job.agent)} sign-in`)
    },
    onError: (error: Error) => toast(`Couldn't start sign-in: ${error.message}`, 'danger'),
  })

  const prepare = useMutation({
    mutationFn: (agent: string) => prepareACPAgent(agent),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: keys.onboarding })
      queryClient.invalidateQueries({ queryKey: keys.acpAgents })
    },
    onError: (error: Error) => toast(`Couldn't download agent: ${error.message}`, 'danger'),
  })

  const save = useMutation({
    mutationFn: () => {
      const next = cloneAgentSettings(draft)
      for (const probe of onboardingProbes) {
        const current = next.acp[probe.agent]
        next.acp[probe.agent] = {
          ...current,
          enabled: readyAgents.has(probe.agent),
        }
      }
      return completeOnboarding({
        settings: next,
        memory: {
          enabled: memoryEnabled,
          agent: preferredMemoryAgent(status.memory?.agent ?? '', readyAgentNames) || undefined,
        },
        acp_keys: compactKeys(acpKeysByAgent),
        completed: true,
      })
    },
    onSuccess: (saved) => {
      window.localStorage.removeItem(STEP_KEY)
      queryClient.setQueryData(keys.onboarding, saved)
      queryClient.setQueryData(keys.onboardingState, { completed: saved.completed })
      queryClient.invalidateQueries({ queryKey: keys.agentSettings })
      queryClient.invalidateQueries({ queryKey: keys.acpAgents })
      onFinished()
    },
  })

  const next = STEPS.at(position + 1)

  return (
    <OnboardingStage
      step={step}
      footer={
        <OnboardingFooter
          nextLabel={next ? 'Continue' : 'Launch Jaz'}
          nextDisabled={step === 'agents' && !canContinue}
          busy={save.isPending}
          error={next ? undefined : save.error?.message}
          onBack={position > 0 ? () => setStep(STEPS[position - 1]) : undefined}
          onNext={() => (next ? setStep(next) : save.mutate())}
        />
      }
    >
      {step === 'appearance' ? (
        <Personalize memory={memoryEnabled} onMemoryChange={setMemoryEnabled} />
      ) : step === 'agents' ? (
        <AgentList
            probes={onboardingProbes}
            remote={remote}
            acpKeysByAgent={acpKeysByAgent}
            loginJobs={loginJobs}
            loginPending={login.isPending ? login.variables?.agent : undefined}
            preparePending={prepare.isPending ? prepare.variables : undefined}
            onPrepare={(agent) => prepare.mutate(agent)}
            onStartLogin={(agent) => {
              const auth = onboardingLoginAuth(agent, draft.acp[agent]?.auth)
              setDraft((current) => withAgentAuth(current, agent, auth))
              login.mutate({ agent, auth })
            }}
            onAPIKeyChange={(agent, value) => setACPKeysByAgent((keys) => ({ ...keys, [agent]: value }))}
          />
      ) : step === 'connections' ? (
        <ConnectionsList />
      ) : step === 'permissions' ? (
        <SettingsCard className="divide-y divide-border">
          <SystemPermissionRows permissions={[...SYSTEM_PERMISSIONS]} />
        </SettingsCard>
      ) : (
        <BotTeam />
      )}
    </OnboardingStage>
  )
}

function StatusBlock({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="mx-auto flex w-full max-w-[420px] items-start gap-3 rounded-card bg-surface p-4 text-ink">
      <span className="mt-0.5 text-danger">{icon}</span>
      <div>
        <p className="text-[13px] font-medium">{title}</p>
        <p className="mt-1 text-[12px] text-ink-3">{text}</p>
      </div>
    </div>
  )
}

function OnboardingShell({ children, onDisconnect }: { children: ReactNode; onDisconnect?: () => void }) {
  const staged = useHorizonUp()
  return (
    <div className="relative flex h-full flex-col">
      {/* Always an escape back to the connect chooser, so onboarding a backend
          you can't finish never traps the app. Right-aligned to clear the macOS
          traffic lights. */}
      <div className={`titlebar-drag relative flex h-[52px] shrink-0 items-center justify-end px-3 ${staged ? 'night' : ''}`}>
        {onDisconnect ? (
          <button
            type="button"
            onClick={onDisconnect}
            className="rounded-full px-2.5 py-1.5 text-[12px] font-medium text-ink-2 transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-surface-2 hover:text-ink"
          >
            Use a different backend
          </button>
        ) : null}
      </div>
      <main className="flex min-h-0 flex-1 items-center justify-center px-5 pb-[52px]">{children}</main>
    </div>
  )
}

function orderedMemoryAgents(agents: string[]): string[] {
  const unique = Array.from(new Set(agents.filter(selectableACPAgent)))
  const rank = new Map(MEMORY_AGENT_PRIORITY.map((agent, index) => [agent, index]))
  return unique.sort((left, right) => {
    const leftRank = rank.get(left) ?? Number.MAX_SAFE_INTEGER
    const rightRank = rank.get(right) ?? Number.MAX_SAFE_INTEGER
    if (leftRank !== rightRank) return leftRank - rightRank
    return left.localeCompare(right)
  })
}

function preferredMemoryAgent(current: string, agents: string[]): string {
  const value = current.trim()
  if (value && agents.includes(value)) return value
  return agents[0] ?? ''
}

function draftFromStatus(status: OnboardingStatus): AgentSettings {
  const settings = cloneAgentSettings(status.settings)
  for (const probe of status.acp.filter((item) => selectableACPAgent(item.agent))) {
    const current = settings.acp[probe.agent]
    settings.acp[probe.agent] = {
      ...current,
      auth: onboardingAuth(current?.auth, probe.recommended_auth),
      enabled: probe.available && Boolean(settings.acp[probe.agent]?.enabled ?? true),
    }
  }
  return settings
}

function onboardingAuth(current?: ACPAgentAuth, recommended?: ACPAgentAuth): ACPAgentAuth {
  if (current?.mode && current.mode !== 'auto') return current
  return {
    mode: recommended?.mode || current?.mode || 'auto',
    path: recommended?.path ?? current?.path ?? '',
  }
}

function onboardingLoginAuth(agent: string, current?: ACPAgentAuth): ACPAgentAuth {
  if (agent === 'antigravity' || agent === 'muse') return { mode: 'existing_cli' }
  if (current?.mode === 'jaz_profile') return current
  return { mode: 'jaz_profile' }
}

function withAgentAuth(settings: AgentSettings, agent: string, auth: ACPAgentAuth): AgentSettings {
  const next = cloneAgentSettings(settings)
  next.acp[agent] = { ...next.acp[agent], auth }
  return next
}
