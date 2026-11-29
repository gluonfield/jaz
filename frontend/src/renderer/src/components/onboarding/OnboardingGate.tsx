import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { SYSTEM_PERMISSIONS } from '@shared/systemPermissions'
import { HorizonBelow, HorizonStatus, useHorizonUp } from '@/components/launch/Horizon'
import { ColorThemeControls } from '@/components/settings/ColorThemeSettings'
import { SystemPermissionRows } from '@/components/settings/SystemPermissionRows'
import { useToast } from '@/components/ui/toast'
import { authProviderLabel } from '@/lib/agentLabel'
import { completeOnboarding, onboardingQuery, onboardingStateQuery } from '@/lib/api/onboarding'
import { cloneAgentSettings, compactKeys } from '@/lib/agentSettings'
import { botsQuery, updateBot } from '@/lib/api/bots'
import { prepareACPAgent, startACPAuthLogin } from '@/lib/api/settings'
import type { ACPAgentAuth, AgentSettings, OnboardingStatus } from '@/lib/api/types'
import { MAX_COLORS, isStockTheme, setColorTheme } from '@/lib/appearanceScheme'
import { disconnectBackend, isLocalBackendUrl, useConnection, useIsCloud } from '@/lib/connection'
import { clientRuntime } from '@/lib/clientRuntime'
import { devPreview } from '@/lib/devPreview'
import { useACPLoginPolling } from '@/lib/hooks/useACPLoginPolling'
import { selectableACPAgent } from '@/lib/agentRuntimes'
import { keys } from '@/lib/query/keys'
import { AgentList, agentReady } from './OnboardingAgents'
import { BotName } from './OnboardingBots'
import { ConnectionsList } from './OnboardingConnections'
import { wakeBot } from './OnboardingLaunch'
import { STEPS, type SetupStep } from './OnboardingSteps'
import { OnboardingFooter, OnboardingStage } from './OnboardingStage'
import { OnboardingWelcome } from './OnboardingWelcome'

const MEMORY_AGENT_PRIORITY = ['codex', 'claude', 'kimi', 'opencode', 'antigravity', 'grok']

// Granting Screen Recording makes macOS restart Jaz, so setup resumes on the
// step it left. A setup with no step saved has yet to begin.
const STEP_KEY = 'jaz.onboarding.step'

function savedStep(): SetupStep | undefined {
  const value = window.localStorage.getItem(STEP_KEY)
  return STEPS.find((step) => step === value)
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
  // The preview pin is one-shot: finishing the flow releases it so "Launch"
  // hands over to the app exactly like a real first run.
  const completed = !preview && (state.data?.completed === true || onboarding.data?.completed === true)

  if (skipOnboarding) return <>{children}</>
  if (completed) return <>{children}</>
  // The launch stage's line stays up while this loads and through the
  // welcome, then opens onto setup.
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
  const [botName, setBotName] = useState<string>()
  const main = useQuery(botsQuery).data?.find((bot) => bot.main)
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
    if (step) window.localStorage.setItem(STEP_KEY, step)
  }, [step])

  const { loginJobs, trackLoginJob } = useACPLoginPolling(() => {
    queryClient.invalidateQueries({ queryKey: keys.onboarding })
    queryClient.invalidateQueries({ queryKey: keys.agentSettings })
    queryClient.invalidateQueries({ queryKey: keys.acpAgents })
  })

  const readyAgents = onboardingProbes
    .filter((probe) => agentReady(probe, acpKeysByAgent[probe.agent] ?? ''))
    .map((probe) => probe.agent)
  const canContinue = readyAgents.length > 0
  const position = STEPS.findIndex((name) => name === step)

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
    mutationKey: keys.onboarding,
    onMutate: () => main && wakeBot(main.avatar, botName?.trim() || main.name),
    mutationFn: async () => {
      const name = botName?.trim()
      if (main && name && name !== main.name) await updateBot(main.id, { name })
      const next = cloneAgentSettings(draft)
      for (const probe of onboardingProbes) {
        const current = next.acp[probe.agent]
        next.acp[probe.agent] = {
          ...current,
          enabled: readyAgents.includes(probe.agent),
        }
      }
      return completeOnboarding({
        settings: next,
        memory: {
          enabled: true,
          agent: memoryAgent(status.memory?.agent, readyAgents),
        },
        acp_keys: compactKeys(acpKeysByAgent),
        completed: true,
      })
    },
    onError: (_error, _variables, passage) => passage?.cancel(),
    onSuccess: async (saved, _variables, passage) => {
      // The app takes setup's place only once the window has closed over it.
      await passage?.shut
      window.localStorage.removeItem(STEP_KEY)
      queryClient.setQueryData(keys.onboarding, saved)
      queryClient.setQueryData(keys.onboardingState, { completed: saved.completed })
      queryClient.invalidateQueries({ queryKey: keys.agentSettings })
      queryClient.invalidateQueries({ queryKey: keys.acpAgents })
      queryClient.invalidateQueries({ queryKey: keys.bots })
      onFinished()
      void passage?.arrive()
    },
  })

  const next = STEPS.at(position + 1)

  if (!step) {
    return (
      <OnboardingWelcome
        onStart={() => {
          // The picker opens on three linked colours, unless a look was chosen.
          if (isStockTheme()) setColorTheme({ colors: MAX_COLORS, harmony: 0 })
          setStep(STEPS[0])
        }}
      />
    )
  }
  return (
    <OnboardingStage
      step={step}
      launching={save.isPending}
      covered={Boolean(save.context)}
      footer={
        <OnboardingFooter
          nextLabel={next ? 'Continue' : 'Launch'}
          nextDisabled={step === 'agents' && !canContinue}
          error={next ? undefined : save.error?.message}
          onBack={position > 0 ? () => setStep(STEPS[position - 1]) : undefined}
          onNext={() => (next ? setStep(next) : save.mutate())}
        />
      }
    >
      {step === 'appearance' ? (
        <div className="grid grid-cols-[240px_minmax(0,1fr)] gap-7">
          <ColorThemeControls />
        </div>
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
        <div className="divide-y divide-ink/10">
          <SystemPermissionRows permissions={SYSTEM_PERMISSIONS} quiet />
        </div>
      ) : main ? (
        <BotName bot={main} name={botName} onNameChange={setBotName} />
      ) : null}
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
  const launching = useIsMutating({ mutationKey: keys.onboarding }) > 0
  return (
    <div className="relative h-full">
      {/* An escape back to the connect chooser, so onboarding a backend you
          can't finish never traps the app; a launch under way has the window
          to itself. Right-aligned to clear the macOS traffic lights. */}
      <div className={`titlebar-drag absolute inset-x-0 top-0 z-10 flex h-[52px] items-center justify-end px-3 ${staged ? 'night' : ''}`}>
        {onDisconnect && !launching ? (
          <button
            type="button"
            onClick={onDisconnect}
            className="rounded-full px-2.5 py-1.5 text-[12px] font-medium text-ink-2 transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-surface-2 hover:text-ink"
          >
            Use a different backend
          </button>
        ) : null}
      </div>
      <main className="h-full">{children}</main>
    </div>
  )
}

// The agent that keeps memory: the saved one while it is connected, else the
// first connected agent in priority order.
function memoryAgent(saved: string | undefined, ready: string[]): string | undefined {
  if (saved && ready.includes(saved)) return saved
  return MEMORY_AGENT_PRIORITY.find((agent) => ready.includes(agent)) ?? [...ready].sort()[0]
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
