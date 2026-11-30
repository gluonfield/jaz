import type { CloudGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import { createFileRoute, useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ThreadRepoPicker } from '@/components/cloud/GitHubRepoPicker'
import { EnvironmentUserSecretsDialog } from '@/components/environments/EnvironmentUserSecrets'
import { useThreadEnvironment } from '@/components/environments/useThreadEnvironment'
import { ExecutionLocationPicker, type ExecutionLocation } from '@/components/home/ExecutionLocationPicker'
import { NewSessionHome } from '@/components/home/NewSessionHome'
import { NewThreadOptions } from '@/components/home/NewThreadOptions'
import { ThreadModeSwitch } from '@/components/home/ThreadModeSwitch'
import { ThreadVisibilityPicker } from '@/components/home/ThreadVisibilityPicker'
import { CloudSpendBanner } from '@/components/session/CloudSpendBanner'
import { deleteAttachmentDraft, saveAttachmentDraft } from '@/components/session/composerAttachmentDraftStore'
import { fileAttachment } from '@/components/session/composerAttachmentTypes'
import { useComposerDraft } from '@/components/session/useComposerDraft'
import { LocalFolderPicker } from '@/components/session/LocalFolderPicker'
import { ProjectPicker } from '@/components/session/NewThreadControls'
import { AgentModelControls, useNewThreadControls } from '@/components/session/useNewThreadControls'
import { FastModeOption } from '@/components/session/NativeModelOptions'
import { TaskWorkspaceControl } from '@/components/session/TaskWorkspaceControl'
import { useToast } from '@/components/ui/toast'
import { ApiError } from '@/lib/api/client'
import { missingEnvironmentSecrets, type EnvironmentUserSecret } from '@/lib/api/cloudEnvironments'
import { spacesQuery } from '@/lib/api/cloudSpaces'
import { useCloudMachinesQuery } from '@/lib/hooks/useCloudCatalogQueries'
import { isSpendCapError } from '@/lib/api/cloudUsage'
import { voiceAvailableQuery } from '@/lib/api/liveVoice'
import { isMachineBridgeUnavailable, machineBridgeQuery, writableMachineGrant } from '@/lib/api/machineBridge'
import { spaceFoldersQuery } from '@/lib/api/spaceFolders'
import { createSession, projectsQuery } from '@/lib/api/sessions'
import { acpAgentSupportsGoal } from '@/lib/agentRuntimes'
import { isCloudViewerRole, useCloudCatalogScope, useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { isLocalBackendUrl, useConnection } from '@/lib/connection'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { useTaskWorkspace } from '@/lib/hooks/useTaskWorkspace'
import { modelSuggestionLabel } from '@/lib/models'
import {
  NEW_SESSION_DIRECTORY_KEY,
  NEW_SESSION_DRAFT_KEY,
  type NewThreadPrompt,
} from '@/lib/newSessionConfig'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import type { SendMessageOptions } from '@/lib/sendMessage'
import { useGlobalVoice } from '@/lib/voice/VoiceProvider'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { submitNewSession, type OpeningAttempt } from '@/routes/-newSessionSubmission'

type NewSearch = {
  project?: string
  space?: string
  environment?: string
}

declare module '@tanstack/history' {
  interface HistoryState {
    startVoice?: boolean
  }
}

function storedString(key: string): string {
  return localStorage.getItem(key) ?? ''
}

export const Route = createFileRoute('/new')({
  validateSearch: (search): NewSearch => ({
    ...(typeof search.project === 'string' ? { project: search.project } : {}),
    ...(typeof search.space === 'string' && search.space.trim() ? { space: search.space.trim() } : {}),
    ...(typeof search.environment === 'string' ? { environment: search.environment } : {}),
  }),
  component: NewSessionPage,
})

// Welcome mode (agent-council pattern): heading + composer centered as one
// group in the middle of the page; the conversation view takes over once the
// first message is on its way.
function NewSessionPage() {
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
  const [missingSecrets, setMissingSecrets] = useState<{ account: string; id: string; slots: EnvironmentUserSecret[] }>()
  const [spendCapError, setSpendCapError] = useState<string | null>(null)
  const [spaceId, setSpaceId] = useState(() => search.space ?? '')
  const [repos, setRepos] = useState<CloudGitRepoSpec[]>([])

  const { account, workspaceID } = useCloudCatalogScope()
  const [folderChoice, setFolderChoice] = useState<{ account: string; space: string; path: string }>()
  const [execution, setExecution] = useState<{ account: string; location: ExecutionLocation; environmentId?: string }>()
  const localDevice = useQuery({
    ...machineBridgeQuery,
    enabled: cloud.active && canRunHere,
  })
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
  const chosen = execution?.account === account ? execution : undefined
  const selection = chosen?.location
  const defaultLocation = cloud.active || cloudOnly ? 'cloud' : 'local'
  const effectiveLocation = cloud.active && canRunHere && selection ? selection : defaultLocation
  const targetIsCloud = effectiveLocation === 'cloud'

  const voiceAvailable = useQuery({ ...voiceAvailableQuery, enabled: !cloudOnly && !cloud.active }).data
  const spaces = useQuery({ ...spacesQuery, enabled: cloud.active })
  const controls = useNewThreadControls(effectiveLocation)
  const incomingPrompt = useLocation({ select: (loc) => loc.state.newThreadPrompt })
  const { setDraft } = useComposerDraft({ storageKey: NEW_SESSION_DRAFT_KEY })
  const { runtimeAvailable, runtime } = controls
  const [directory, setDirectory] = useState(
    () => (!cloud.active ? search.project : undefined) ?? storedString(NEW_SESSION_DIRECTORY_KEY),
  )
  // Canvas threads show a board instead of a transcript; fixed at creation.
  const [canvas, setCanvas] = useState(false)
  const projects = useQuery({ ...projectsQuery, enabled: !cloudOnly && !cloud.active })
  const project = projects.data?.find((item) => item.path === directory)
  const spaceFolders = useQuery({ ...spaceFoldersQuery(workspaceID), enabled: cloud.active && canRunHere })
  const folder = folderChoice?.account === account && folderChoice.space === spaceId
    ? folderChoice.path
    : spaceId ? spaceFolders.data?.[spaceId] ?? '' : ''
  const executionDirectory = targetIsCloud ? '' : cloud.active ? folder : directory
  const workspace = useTaskWorkspace(executionDirectory)
  const { source: directoryInfo, ready: workspaceReady, worktree } = workspace
  const directoryIsGit = directoryInfo.data?.git === true
  const needsBridge = cloud.active && !targetIsCloud && controls.usesCloudModel
  const grant = needsBridge ? writableMachineGrant(localDevice.data?.config.grants ?? [], executionDirectory) : undefined
  const bridgeReady = !needsBridge || Boolean(localDeviceID && localDevice.data?.connected && localDevice.data.config.allow_exec && grant)
  const bridgeHelp = localDevice.data?.config.allow_exec
    ? 'Choose a folder with write access in Connected machines'
    : 'Enable execution in Connected machines to use a Cloud model here'
  const folderReady = targetIsCloud || !cloud.active || !spaceId || !spaceFolders.isPending

  useEffect(() => {
    if (!cloud.active && search.project !== undefined) setDirectory(search.project)
  }, [cloud.active, search.project])

  useEffect(() => {
    if (!cloud.active) localStorage.setItem(NEW_SESSION_DIRECTORY_KEY, directory)
  }, [cloud.active, directory])

  // A directory from another backend won't exist here; drop it on a 4xx reject.
  useEffect(() => {
    const error = directoryInfo.error
    if (!cloud.active && !targetIsCloud && directory && project === undefined && error instanceof ApiError && error.status >= 400 && error.status < 500) {
      setDirectory('')
    }
  }, [cloud.active, directory, project, directoryInfo.error, targetIsCloud])

  useEffect(() => {
    setRepos([])
    if (!cloud.active) {
      setSpaceId('')
      return
    }
    setSpaceId(search.space ?? '')
  }, [cloud.active, cloud.activeWorkspaceId, search.space])

  const selectedSpace = spaceId ? spaces.data?.find((item) => item.id === spaceId) : undefined
  const [sharingDevice, setSharingDevice] = useState<{ account: string; space: string }>()
  const sharedDevice = !targetIsCloud && selectedSpace && selectedSpace.visibility !== 'private'
  const personalSources = Boolean(sharedDevice && sharingDevice?.account === account && sharingDevice.space === spaceId)
  const canStart = workspaceReady && bridgeReady && folderReady && (!sharedDevice || personalSources)
  const { environment, choices: environmentChoices, modal: environmentsModal } = useThreadEnvironment(
    cloud.active && !isViewer && cloud.capabilities.cloud_environments === true,
    chosen?.environmentId ?? search.environment,
    selectedSpace,
  )

  const openingAttempt = useRef<OpeningAttempt>(undefined)
  const handleStart = async (text?: string, options: SendMessageOptions = {}, fromApp = false) => {
    if (isViewer && targetIsCloud) {
      toast('Viewers have read-only access in this workspace.', 'danger')
      return
    }
    if (text === undefined && voice.sessionId && voice.phase !== 'off') {
      await navigate({ to: '/sessions/$sessionId', params: { sessionId: voice.sessionId } })
      return
    }
    if (!runtimeAvailable) {
      toast(
        targetIsCloud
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
    if (controls.reasoningBlocked) {
      toast(controls.reasoningStatus === 'error'
        ? 'Model capabilities are unavailable. Try again in a moment.'
        : 'Model capabilities are still loading. Try again in a moment.', 'danger')
      return
    }
    setCreating(true)
    setSpendCapError(null)
    try {
      const baseInput = controls.sessionConfig(
        { directory: executionDirectory, worktree, canvas: !cloud.active && canvas },
        text?.trim() || undefined,
      )
      const input = cloud.active
        ? {
            ...baseInput,
            ...(spaceId ? { space_id: spaceId } : {}),
            environment_id: targetIsCloud ? environment.requestId : undefined,
            git_repos: targetIsCloud && environment.picksRepos && repos.length ? repos : undefined,
            executor_target: !targetIsCloud && localDevice.data?.connected && localDeviceID ? `device:${localDeviceID}` : undefined,
            device_grant_id: grant?.id,
            personal_sources_enabled: personalSources || undefined,
          }
        : baseInput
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
            sessionStorage.removeItem(NEW_SESSION_DRAFT_KEY)
            void deleteAttachmentDraft(NEW_SESSION_DRAFT_KEY, 'session')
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
        setMissingSecrets({ account, ...missing })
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
    void navigate({ replace: true, state: (previous) => ({ ...previous, newThreadPrompt: undefined }) })
    if (prompt.mode === 'send' && !(isViewer && targetIsCloud)) {
      void handleStart(prompt.text, { files: prompt.files }, true)
      return
    }
    setDraft({ text: prompt.text, tokens: new Map() })
    if (prompt.files?.length) void saveAttachmentDraft(NEW_SESSION_DRAFT_KEY, 'session', prompt.files.map(fileAttachment)).catch(() => {})
  })
  useEffect(() => {
    if (!incomingPrompt) return
    if (incomingPrompt.mode === 'send' && (!controls.ready || !canStart || (!cloud.active && search.project !== undefined && search.project !== directory))) return
    consumePrompt(incomingPrompt)
  }, [incomingPrompt, controls.ready, canStart, search.project, directory, cloud.active])

  // Phone: the controls live in a header dropdown, which sits above the
  // composer, so their own popovers open downward.
  const isMobile = useIsMobile()
  const controlPlacement = isMobile ? 'below' : 'above'
  const modelLabel =
    controls.model === '' ? controls.activeAgentLabel : modelSuggestionLabel(controls.modelSuggestions, controls.model)
  const directoryLabel = directory
    ? (project?.name ?? directory.split(/[\\/]+/).filter(Boolean).at(-1) ?? directory)
    : ''
  const optionsTitle = controls.showModelPicker
    ? modelLabel
    : controls.showAgentPicker
      ? controls.activeAgentLabel
      : 'Options'
  const optionsSubtitle = [
    targetIsCloud ? 'Cloud' : '',
    controls.showModelPicker ? controls.effort : '',
    cloud.active ? selectedSpace?.name : controls.showProjectPicker ? directoryLabel : '',
  ]
    .filter(Boolean)
    .join(' · ')

  const readOnly = isViewer && targetIsCloud
  const agentControls = <AgentModelControls controls={controls} placement={controlPlacement} disabled={creating || readOnly} />
  // The thread's setup sits on a shelf above the composer: where it runs, and
  // whether it is a chat or a canvas.
  const setupControls = (
    <>
      {cloud.active && (
        <ExecutionLocationPicker
          location={effectiveLocation}
          localAvailable={canRunHere}
          machines={machines}
          environments={environmentChoices}
          onChange={(location, environmentId) => setExecution({ account, location, environmentId: environmentId ?? chosen?.environmentId })}
          placement={controlPlacement}
          disabled={creating || readOnly}
        />
      )}
      {cloud.active && (
        <ThreadVisibilityPicker
          spaceId={spaceId}
          spaces={spaces.data ?? []}
          placement={controlPlacement}
          disabled={creating || readOnly}
          onChange={(nextSpaceId) => {
            setSpaceId(nextSpaceId)
            setRepos([])
          }}
        />
      )}
      {targetIsCloud ? (
        <>
          {environment.picksRepos ? (
            <ThreadRepoPicker
              value={repos}
              placement={controlPlacement}
              disabled={creating || readOnly}
              includePersonal={!selectedSpace || selectedSpace.visibility === 'private'}
              onChange={setRepos}
            />
          ) : null}
          <span className="flex-1" />
        </>
      ) : (
        <>
          {cloud.active ? (
            <LocalFolderPicker
              key={`${workspaceID}:${spaceId}`}
              workspaceId={workspaceID}
              spaceId={spaceId}
              value={folder}
              placement={controlPlacement}
              disabled={creating || readOnly}
              onChange={(path) => setFolderChoice({ account, space: spaceId, path })}
            />
          ) : controls.showProjectPicker ? (
            <ProjectPicker
              value={directory}
              placement={controlPlacement}
              disabled={creating}
              onChange={setDirectory}
            />
          ) : null}
          {directoryIsGit || directoryInfo.isError ? (
            <TaskWorkspaceControl worktree={workspace.choice} revision={directoryInfo.data?.revision} directory={executionDirectory} disabled={creating} onChange={workspace.setChoice} />
          ) : null}
          {directoryInfo.isError ? (
            <button type="button" onClick={() => void directoryInfo.refetch()} className="px-2 text-[12px] text-danger">Retry project check</button>
          ) : null}
          <span className="flex-1" />
          {sharedDevice ? (
            <label className="flex items-center gap-1.5 px-2 text-[12px] text-ink-2">
              <input type="checkbox" checked={personalSources} disabled={creating} onChange={(event) => setSharingDevice(event.target.checked ? { account, space: spaceId } : undefined)} />
              Enable personal sources
            </label>
          ) : null}
          {!cloud.active && <ThreadModeSwitch canvas={canvas} onChange={setCanvas} disabled={creating} />}
        </>
      )}
    </>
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
      {missingSecrets?.account === account ? (
        <EnvironmentUserSecretsDialog workspaceID={workspaceID} id={missingSecrets.id} slots={missingSecrets.slots} onClose={() => setMissingSecrets(undefined)} />
      ) : null}
      <NewSessionHome
        creating={creating}
        disabled={readOnly || !runtimeAvailable || !canStart}
        placeholder={readOnly ? 'View-only access — viewers cannot start new chats' : !bridgeReady ? bridgeHelp : undefined}
        goalAvailable={!cloud.active && acpAgentSupportsGoal(runtime)}
        leftSlot={isMobile ? null : agentControls}
        shelf={isMobile ? null : setupControls}
        banner={targetIsCloud ? <CloudSpendBanner capError={spendCapError} onClearError={() => setSpendCapError(null)} /> : null}
        canvas={!cloud.active && canvas}
        optionsSlot={controls.fastMode ? <FastModeOption {...controls.fastMode} disabled={creating || readOnly} /> : null}
        draftStorageKey={NEW_SESSION_DRAFT_KEY}
        // Tokens freeze their absolute expansion at insert time, so re-picking
        // the directory after tagging keeps old tags valid rather than rebasing
        // them.
        fileRoot={cloud.active && !executionDirectory ? undefined : executionDirectory}
        onSend={handleStart}
        onVoice={!targetIsCloud && !cloud.active && !readOnly && voiceAvailable ? () => void handleStart() : undefined}
      />
    </>
  )
}
