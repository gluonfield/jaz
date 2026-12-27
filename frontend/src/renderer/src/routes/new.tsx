import { threadRepoSelection, type CloudGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import { createFileRoute, useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ThreadRepoPicker } from '@/components/cloud/GitHubRepoPicker'
import { EnvironmentUserSecretsDialog } from '@/components/environments/EnvironmentUserSecrets'
import { useThreadEnvironment } from '@/components/environments/useThreadEnvironment'
import { ExecutionLocationPicker, type ExecutionLocation } from '@/components/home/ExecutionLocationPicker'
import { NewSessionHome } from '@/components/home/NewSessionHome'
import { NewThreadOptions } from '@/components/home/NewThreadOptions'
import { ThreadModeSwitch, type ThreadMode } from '@/components/home/ThreadModeSwitch'
import { ProjectPicker } from '@/components/home/ProjectPicker'
import { useMachineAccess } from '@/components/home/useMachineAccess'
import { useProjectWorktree } from '@/components/home/useProjectWorktree'
import { CloudSpendBanner } from '@/components/session/CloudSpendBanner'
import { deleteAttachmentDraft, saveAttachmentDraft } from '@/components/session/composerAttachmentDraftStore'
import { fileAttachment } from '@/components/session/composerAttachmentTypes'
import { useComposerDraft } from '@/components/session/useComposerDraft'
import { AgentModelControls, useNewThreadControls, useNewThreadVoice } from '@/components/session/useNewThreadControls'
import { FastModeOption } from '@/components/session/NativeModelOptions'
import { useToast } from '@/components/ui/toast'
import { missingEnvironmentSecrets, type EnvironmentUserSecret } from '@/lib/api/cloudEnvironments'
import { useCloudMachinesQuery } from '@/lib/hooks/useCloudCatalogQueries'
import { isSpendCapError } from '@/lib/api/cloudUsage'
import { isMachineBridgeUnavailable, machineBridgeQuery } from '@/lib/api/machineBridge'
import { projectsQuery } from '@/lib/api/projects'
import { createSession } from '@/lib/api/sessions'
import { acpAgentSupportsGoal } from '@/lib/agentRuntimes'
import { isCloudViewerRole, useCloudCatalogScope, useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { isLocalBackendUrl, useConnection } from '@/lib/connection'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { modelSuggestionLabel } from '@/lib/models'
import { NEW_SESSION_DRAFT_KEY, type NewThreadPrompt } from '@/lib/newSessionConfig'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import type { SendMessageOptions } from '@/lib/sendMessage'
import { useGlobalVoice } from '@/lib/voice/VoiceProvider'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { submitNewSession, type OpeningAttempt } from '@/routes/-newSessionSubmission'

type NewSearch = {
  space?: string
  environment?: string
}

declare module '@tanstack/history' {
  interface HistoryState {
    startVoice?: boolean
  }
}

export const Route = createFileRoute('/new')({
  validateSearch: (search): NewSearch => ({
    ...(typeof search.space === 'string' && search.space.trim() ? { space: search.space.trim() } : {}),
    ...(typeof search.environment === 'string' ? { environment: search.environment } : {}),
  }),
  component: NewSessionPage,
})

// Welcome mode (agent-council pattern): heading + composer centered as one
// group in the middle of the page; the conversation view takes over once the
// first message is on its way.
function NewSessionPage() {
  const scope = useCloudCatalogScope()
  return <NewSession key={scope.account} scope={scope} />
}

function NewSession({ scope }: { scope: ReturnType<typeof useCloudCatalogScope> }) {
  const voice = useGlobalVoice()
  const cloud = useCloudSession()
  const cloudOnly = useIsCloudOnly()
  const isViewer = cloud.active && isCloudViewerRole(cloud.user?.role)
  const connection = useConnection()
  const canRunHere = !cloudOnly && !isViewer && isLocalBackendUrl(connection.url)
  const navigate = useNavigate()
  const search = Route.useSearch()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [creating, setCreating] = useState(false)
  const [missingSecrets, setMissingSecrets] = useState<{ id: string; slots: EnvironmentUserSecret[] }>()
  const [spendCapError, setSpendCapError] = useState<string | null>(null)
  const [chosenSpace, setSpaceId] = useState(() => search.space ?? '')
  const [repoOverride, setRepoOverride] = useState<CloudGitRepoSpec[]>()

  const [execution, setExecution] = useState<{ location: ExecutionLocation; environmentId?: string }>()
  const localDevice = useQuery({ ...machineBridgeQuery(scope), enabled: cloud.active && canRunHere })
  const connectedMachines = useQuery({
    ...useCloudMachinesQuery(),
    enabled: cloud.active && !isViewer,
  })
  const owner = cloud.user?.id
  const localDeviceID = canRunHere ? localDevice.data?.device_id : ''
  const deviceIdentityKnown = localDeviceID !== undefined || isMachineBridgeUnavailable(localDevice.error)
  const machines = owner && !isViewer && deviceIdentityKnown
    ? (connectedMachines.data ?? []).filter((machine) =>
        machine.online && machine.user_id === owner && machine.device_id !== localDeviceID,
      )
    : []
  const selection = execution?.location
  const defaultLocation = cloud.active || cloudOnly ? 'cloud' : 'local'
  const effectiveLocation = cloud.active && canRunHere && selection ? selection : defaultLocation
  const targetIsCloud = effectiveLocation === 'cloud'

  const voiceAvailable = useNewThreadVoice()
  const projects = useQuery(projectsQuery)
  const [mode, setMode] = useState<ThreadMode>('chat')
  const atlas = !cloud.active && mode === 'atlas'
  const writableProjects = (projects.data ?? []).filter((item) => item.role !== 'viewer')
  const onlyProject = atlas && writableProjects.length === 1 ? writableProjects[0] : undefined
  const spaceId = onlyProject?.id ?? chosenSpace
  const selectedProject = (atlas ? writableProjects : projects.data)?.find((item) => item.id === spaceId)
  const controls = useNewThreadControls({ preset: selectedProject?.default_model })
  const incomingPrompt = useLocation({ select: (loc) => loc.state.newThreadPrompt })
  const draftKey = controls.isCloudTarget ? `${NEW_SESSION_DRAFT_KEY}:${scope.account}` : NEW_SESSION_DRAFT_KEY
  const { setDraft } = useComposerDraft({ storageKey: draftKey })
  const { runtimeAvailable, runtime } = controls
  // The backend places a project's chats in its folders; the default folder here
  // roots file mentions and, for a Cloud model on this machine, needs a grant.
  const { path, worktree, control: worktreeControl } = useProjectWorktree(!cloud.active && !targetIsCloud ? spaceId : '', creating)
  const needsBridge = cloud.active && !targetIsCloud
  const access = useMachineAccess(scope, needsBridge ? localDevice : undefined, spaceId, selectedProject)

  useEffect(() => {
    setRepoOverride(undefined)
    setSpaceId(search.space ?? '')
  }, [search.space])

  const canStart = (!atlas || Boolean(selectedProject)) && (!access || Boolean(access.execution))
  const { environment, choices: environmentChoices, modal: environmentsModal } = useThreadEnvironment(
    cloud.active && !isViewer && cloud.capabilities.cloud_environments === true,
    execution?.environmentId ?? search.environment,
    selectedProject,
  )

  const repos = threadRepoSelection(targetIsCloud && environment.picksRepos, selectedProject?.repos, repoOverride)
  const openingAttempt = useRef<OpeningAttempt>(undefined)
  const handleStart = async (text?: string, options: SendMessageOptions = {}, fromApp = false) => {
    if (isViewer) {
      toast('Viewers have read-only access in this workspace.', 'danger')
      return
    }
    if (text === undefined && voice.sessionId && voice.phase !== 'off') {
      await navigate({ to: '/sessions/$sessionId', params: { sessionId: voice.sessionId } })
      return
    }
    if (!runtimeAvailable) {
      toast(
        controls.isCloudTarget
          ? 'No cloud models are configured for your workspace.'
          : 'Connect an agent in Settings before starting a session.',
        'danger',
      )
      return
    }
    if (!canStart) {
      toast('Check the project workspace before starting a chat.', 'danger')
      return
    }
    if (controls.modelError) {
      toast(controls.modelError, 'danger')
      return
    }
    setCreating(true)
    setSpendCapError(null)
    try {
      const input = {
        ...controls.sessionConfig(),
        worktree,
        ...(!cloud.active && mode !== 'chat' ? { artifact_surface: mode } : {}),
        ...(spaceId ? { space_id: spaceId } : {}),
        ...(cloud.active ? {
          environment_id: targetIsCloud ? environment.requestId : undefined,
          git_repos: repos?.override,
          ...access?.execution,
        } : {}),
      }
      if (text === undefined) {
        const session = await createSession(input)
        invalidateSessionLists(queryClient, { session: session.id })
        await navigate({
          to: '/sessions/$sessionId',
          params: { sessionId: session.id },
          state: { startVoice: true },
        })
        return
      }
      await submitNewSession(
        input,
        text,
        options,
        (initialSessionPrompt) => {
          const sessionId = initialSessionPrompt.sessionId
          if (!fromApp) {
            sessionStorage.removeItem(draftKey)
            void deleteAttachmentDraft(draftKey, 'session')
          }
          invalidateSessionLists(queryClient, { session: sessionId })
          void navigate({
            to: '/sessions/$sessionId',
            params: { sessionId },
            replace: fromApp,
            state: { initialSessionPrompt },
          })
        },
        openingAttempt,
      )
    } catch (error) {
      const missing = missingEnvironmentSecrets(error)
      if (missing) {
        setMissingSecrets(missing)
        setCreating(false)
        return
      }
      if (isSpendCapError(error)) {
        setSpendCapError((error as Error).message || 'Monthly spend cap reached.')
      }
      toast(`Couldn't start a session: ${(error as Error).message}`, 'danger')
      setCreating(false)
    }
  }

  const handledPrompt = useRef<NewThreadPrompt>(undefined)
  const consumePrompt = useEffectEvent((prompt: NewThreadPrompt) => {
    if (handledPrompt.current === prompt) return
    handledPrompt.current = prompt
    void navigate({ replace: true, search: true, state: (previous) => ({ ...previous, newThreadPrompt: undefined }) })
    if (prompt.mode === 'send' && !isViewer) {
      void handleStart(prompt.text, { files: prompt.files }, true)
      return
    }
    setDraft({ text: prompt.text, tokens: new Map() })
    if (prompt.files?.length) void saveAttachmentDraft(draftKey, 'session', prompt.files.map(fileAttachment)).catch(() => {})
  })
  useEffect(() => {
    if (!incomingPrompt) return
    if (incomingPrompt.mode === 'send' && (!controls.ready || !canStart || (search.space !== undefined && search.space !== spaceId))) return
    consumePrompt(incomingPrompt)
  }, [incomingPrompt, controls.ready, canStart, search.space, spaceId])

  // Phone: the controls live in a header dropdown, which sits above the
  // composer, so their own popovers open downward.
  const isMobile = useIsMobile()
  const controlPlacement = isMobile ? 'below' : 'above'
  const modelLabel =
    controls.model === '' ? controls.activeAgentLabel : modelSuggestionLabel(controls.modelSuggestions, controls.model)
  const optionsTitle = controls.showModelPicker
    ? modelLabel
    : controls.showAgentPicker
      ? controls.activeAgentLabel
      : 'Options'
  const optionsSubtitle = [
    targetIsCloud ? 'Cloud' : '',
    controls.showModelPicker ? controls.effort : '',
    selectedProject?.name,
  ]
    .filter(Boolean)
    .join(' · ')

  const agentControls = <AgentModelControls controls={controls} placement={controlPlacement} disabled={creating || isViewer} />
  // The thread's setup sits on a row above the composer: where it runs, and
  // which surface it opens.
  const atlasPlaceholder = selectedProject ? 'What should we map in Atlas?' : 'Choose or create a project for Atlas'
  const setupControls = (
    <fieldset className="contents" disabled={creating || isViewer}>
      {cloud.active && (
        <ExecutionLocationPicker
          location={effectiveLocation}
          localAvailable={canRunHere}
          machines={machines}
          environments={environmentChoices}
          onChange={(location, environmentId) => setExecution({ location, environmentId: environmentId ?? execution?.environmentId })}
          placement={controlPlacement}
          disabled={creating || isViewer}
        />
      )}
      {onlyProject ? (
        <span className="truncate text-xs text-ink-2">{onlyProject.name}</span>
      ) : controls.showProjectPicker || atlas ? (
        <ProjectPicker
          value={spaceId}
          projects={writableProjects}
          required={atlas}
          placement={controlPlacement}
          disabled={creating || isViewer}
          onChange={(next) => {
            setSpaceId(next)
            setRepoOverride(undefined)
          }}
        />
      ) : null}
      {targetIsCloud ? (
        <>
          {repos ? (
            <ThreadRepoPicker
              value={repos.selected}
              placement={controlPlacement}
              disabled={creating || isViewer}
              includePersonal
              onChange={setRepoOverride}
            />
          ) : null}
          <span className="flex-1" />
        </>
      ) : (
        <>
          {access?.control ?? worktreeControl}
          <span className="flex-1" />
          {!cloud.active && <ThreadModeSwitch mode={mode} disabled={creating} onChange={setMode} />}
        </>
      )}
    </fieldset>
  )

  return (
    <>
      {isMobile ? (
        <NewThreadOptions title={optionsTitle} subtitle={optionsSubtitle || undefined}>
          {agentControls}
          {setupControls}
        </NewThreadOptions>
      ) : null}
      {environmentsModal}
      {missingSecrets ? (
        <EnvironmentUserSecretsDialog workspaceID={scope.workspaceID} id={missingSecrets.id} slots={missingSecrets.slots} onClose={() => setMissingSecrets(undefined)} />
      ) : null}
      <NewSessionHome
        creating={creating}
        disabled={isViewer || !runtimeAvailable || !canStart}
        placeholder={isViewer ? 'Viewers cannot start new chats' : atlas ? atlasPlaceholder : undefined}
        notice={access?.notice}
        goalAvailable={!cloud.active && acpAgentSupportsGoal(runtime)}
        model={isMobile ? null : agentControls}
        setup={isMobile ? null : setupControls}
        banner={controls.isCloudTarget ? <CloudSpendBanner capError={spendCapError} onClearError={() => setSpendCapError(null)} /> : null}
        canvas={!cloud.active && mode === 'canvas'}
        optionsSlot={controls.fastMode ? <FastModeOption {...controls.fastMode} disabled={creating || isViewer} /> : null}
        draftStorageKey={draftKey}
        // Tokens freeze their absolute expansion at insert time, so re-picking
        // the project after tagging keeps old tags valid rather than rebasing
        // them.
        fileRoot={cloud.active ? access?.execution?.device_cwd : path}
        onSend={(text, options) => handleStart(text, options)}
        onVoice={!isViewer && voiceAvailable ? () => void handleStart() : undefined}
      />
    </>
  )
}
