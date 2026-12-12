import { hasLiveInvalidations } from '@/lib/query/liveInvalidations'
import { legacySessionPath, submitThreadTurn, threadCapabilities, threadPath, threadReadPath } from '@/lib/api/canonicalThreads'
import type { CreateThread, InitialMessage, Queue, QueueMutation as ThreadQueueMutation } from '@/lib/api/canonicalThreadTypes'
import type { CloudThreadGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import type { UsageWindow } from '@/lib/usageWindow'
import { ApiError, readAPIResponse } from '@/lib/api/response'
import { queryOptions } from '@tanstack/react-query'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import { request } from '@/lib/api/client'
import { sanitizeAssetOrigin, type ResolvedAsset } from '@/lib/artifacts'
import { backendTransportUrl } from '@/lib/clientRuntime'
import type { MessageContextInput } from '@/lib/messageContext'
import { telemetry } from '@/lib/telemetry'
import { keys } from '../query/keys'
import {
  apiBaseUrl,
  apiEmbeddedGetUrl,
  apiFetch,
  apiRequestRevision,
  apiWorkspaceSignal,
  apiUrl,
  cachedApiAuthToken,
  del,
  get,
  isCloudApiSession,
  patch,
  post,
  put,
  resolveBackendUrl,
  secureBackendConnection,
} from './client'
import { updateThreadUserState } from './threadUserState'
import { markThreadSeen } from './feed'
import {
  cloudRunFileBytes,
  cloudRunFileDownloadUrl,
  cloudRunFileUrl,
  grantCloudRunAsset,
  normalizeAssetGrant,
  readCloudRunFile,
  uploadCloudFile,
  type AssetGrantWire,
} from './cloudUploads'
import {
  cancelCloudThread,
  cloudThreadToSession,
  deleteCloudThread,
  patchCloudThread,
  type CloudThread,
} from './cloudThreads'
import {
  type Attachment,
  type ChatMessage,
  type DailyUsage,
  type HealthResponse,
  type QueuedMessage,
  type QueuedMessageInput,
  type RepoInfo,
  type SessionFileRead,
  type Session,
  type SessionEvent,
  type SessionMessages,
  type SessionOverview,
} from './types'

export interface CreateSessionInput extends Omit<CreateThread,
  'initial_message' | 'idempotency_key' | 'client_message_id' | 'git_repos'> {
  runtime?: 'acp'
  agent?: string
  directory?: string
  worktree?: boolean
  artifact_surface?: 'chat' | 'canvas'
  // Per-session overrides of the Settings > Agents defaults; model_provider
  // applies to ACP agents with provider-backed models.
  model_provider?: string
  backend?: 'cloud'
  execution_mode?: 'cloud' | 'local_acp'
  device_grant_id?: string
  device_cwd?: string
  personal_sources_enabled?: boolean
  cloud_credential_profile_id?: string
  cloud_workspace_id?: string
  config_options?: Record<string, string>
  visibility?: 'private' | 'space'
  git_repos?: CloudThreadGitRepoSpec[]
  git_repo?: string
  git_base_branch?: string
  git_branch?: string
}

type OpeningThreadInput = { message?: InitialMessage; requestId: string }

export function usesCloudThread(input: CreateSessionInput): boolean {
  return isCloudApiSession() || input.backend === 'cloud' || Boolean(input.model_profile_id) || input.execution_mode === 'local_acp'
}

export function createsWithOpeningTurn(input: CreateSessionInput): boolean {
  if (!isCloudApiSession() && input.backend === 'cloud' && input.executor_target) return false
  const deferredLocalConfig = input.execution_mode !== 'local_acp' && Object.keys(input.config_options ?? {}).length > 0
  return !deferredLocalConfig && Boolean(threadCapabilities(usesCloudThread(input)).create_with_initial_message)
}

function threadSession(thread: Session | CloudThread): Session {
  return 'slug' in thread ? thread : cloudThreadToSession(thread)
}

export async function createSession(input: CreateSessionInput = {}, opening?: OpeningThreadInput): Promise<Session> {
  const directCloud = isCloudApiSession()
  if (directCloud && (input.cloud_credential_profile_id || input.execution_mode === 'local_acp')) {
    throw new Error('Native runs must be started from the paired Desktop')
  }
  const { config_options, cloud_workspace_id, ...payload } = input
  const canonical = directCloud || opening !== undefined || input.execution_mode === 'local_acp'
    || (input.backend === 'cloud' && Boolean(input.executor_target))
  const path = canonical ? threadPath() : '/v1/sessions'
  const outgoing = directCloud ? {
    title: input.title,
    space_id: input.space_id,
    agent: input.agent,
    model_profile_id: input.model_profile_id,
    model: input.model,
    reasoning_effort: input.reasoning_effort,
    source_type: input.source_type,
    source_id: input.source_id,
    device_grant_id: input.device_grant_id,
    device_cwd: input.device_cwd,
    personal_sources_enabled: input.personal_sources_enabled,
    environment_id: input.environment_id,
    git_repos: input.git_repos,
    git_repo: input.git_repo,
    git_base_branch: input.git_base_branch,
    git_branch: input.git_branch,
  } : payload
  const init = {
    method: 'POST',
    headers: { ...cloudWorkspaceHeaders(cloud_workspace_id), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...outgoing,
      ...(input.execution_mode === 'local_acp' ? { config_options } : {}),
      executor_target: input.executor_target ?? input.machine_id,
      ...(opening ? {
        initial_message: opening.message,
        idempotency_key: opening.requestId,
        client_message_id: opening.requestId,
      } : {}),
    }),
  }
  const session = canonical
    ? threadSession(await request<Session | CloudThread>(path, init))
    : await request<Session>(path, init)
  if (session.backend !== 'cloud') {
    for (const [id, value] of Object.entries(config_options ?? {})) {
      await setSessionAgentConfig(session.id, id, value)
    }
  }
  telemetry.threadCreated({
    worktree: Boolean(input.worktree),
    hasDirectory: Boolean(input.directory),
    hasModelOverride: Boolean(input.model),
    hasProviderOverride: Boolean(input.model_provider),
    hasReasoningEffort: Boolean(input.reasoning_effort),
  })
  return session
}

export async function getSession(id: string, signal?: AbortSignal): Promise<Session> {
  const path = threadReadPath(id, '', 'pagination')
  if (path === legacySessionPath(id)) return get<Session>(path, { signal })
  return threadSession(await get<Session | CloudThread>(path, { signal }))
}

export function setSessionAgentConfig(sessionId: string, id: string, value: string): Promise<void> {
  return put<void>(`/v1/sessions/${sessionId}/agent/config`, { id, value })
}

export const sessionQuery = (id: string) =>
  queryOptions({
    queryKey: keys.session(id),
    queryFn: () => getSession(id),
    staleTime: 30_000,
  })

// Live events a mounted thread receives over SSE (useSessionEvents writes
// them here); there is nothing to fetch, and the cache outlives the page.
export const sessionEventsQuery = (id: string) =>
  queryOptions<SessionEvent[]>({
    queryKey: keys.sessionEvents(id),
    queryFn: () => [],
    initialData: [],
    staleTime: Infinity,
    gcTime: Infinity,
  })

export interface SideChatMessageInput {
  id: string
  message: string
  contexts?: MessageContextInput[]
  attachment_ids?: string[]
}

export function sendSessionSideChat(id: string, input: SideChatMessageInput): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>(`/v1/sessions/${id}/side-chat`, input)
}

// sessionFilePath addresses a session file's raw content: GET reads it with an
// ETag, and PUT replaces it, honouring If-Match.
export function sessionFilePath(sessionId: string, path: string): string {
  const params = new URLSearchParams({ path, raw: '1' })
  return `/v1/sessions/${encodeURIComponent(sessionId)}/file?${params.toString()}`
}

// saveSessionFile writes content over the version read and returns the
// version written; a file changed since that read is refused with 412.
export async function saveSessionFile(sessionId: string, path: string, content: string, version: string): Promise<string> {
  const response = await apiFetch(sessionFilePath(sessionId, path), { method: 'PUT', headers: { 'If-Match': version }, body: content })
  if (!response.ok) throw new ApiError(response.status, `could not save ${path}`)
  return response.headers.get('ETag')!
}

// createSessionFile writes a file that does not exist yet, with its folder.
export async function createSessionFile(sessionId: string, path: string, content: Blob): Promise<void> {
  const response = await apiFetch(sessionFilePath(sessionId, path), { method: 'PUT', headers: { 'If-None-Match': '*' }, body: content })
  if (!response.ok) throw new ApiError(response.status, `could not create ${path}`)
}

export function sessionCloudRunId(session?: Pick<Session, 'id' | 'backend' | 'run_id'>): string | undefined {
  if (!session) return undefined
  if (session.backend === 'cloud' || isCloudApiSession()) {
    return session.run_id || session.id
  }
  return undefined
}

export function effectiveCloudRunId(sessionId: string, cloudRunId?: string): string | undefined {
  if (cloudRunId) return cloudRunId
  return isCloudApiSession() ? sessionId : undefined
}

export async function sessionFileBytes(
  sessionId: string,
  path: string,
  signal?: AbortSignal,
  cloudRunId?: string,
): Promise<ArrayBuffer> {
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  if (runId) {
    return cloudRunFileBytes(runId, path, signal)
  }
  return (await localSessionFileResponse(sessionId, path, signal)).arrayBuffer()
}

async function localSessionFileResponse(sessionId: string, path: string, signal?: AbortSignal): Promise<Response> {
  const response = await apiFetch(sessionFilePath(sessionId, path), { signal })
  if (!response.ok) await readAPIResponse(response)
  return response
}

export async function localSessionPDFBlob(sessionId: string, path: string, signal?: AbortSignal): Promise<Blob> {
  const blob = await (await localSessionFileResponse(sessionId, path, signal)).blob()
  return blob.slice(0, blob.size, 'application/pdf')
}

export function sessionFileRawUrl(sessionId: string, path: string, cloudRunId?: string): string {
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  if (runId) {
    return cloudRunFileUrl(runId, path)
  }
  if (!secureBackendConnection(apiBaseUrl())) throw new Error('Remote connections require HTTPS')
  return backendTransportUrl(apiUrl(sessionFilePath(sessionId, path)))
}

async function grantSessionFileUrl(sessionId: string, path: string, signal?: AbortSignal) {
  const url = sessionFileRawUrl(sessionId, path)
  const params = new URLSearchParams({ path })
  const endpoint = `/v1/sessions/${encodeURIComponent(sessionId)}/file/grant?${params}`
  const lifetime = apiWorkspaceSignal(signal)
  const { token } = await post<{ token: string }>(endpoint, undefined, lifetime)
  lifetime.throwIfAborted()
  if (!token) throw new Error('Backend returned an invalid file grant')
  return url + '&grant=' + encodeURIComponent(token)
}

export function sessionFileGrantQuery(sessionId: string, path: string, cloudRunId?: string) {
  return queryOptions({
    queryKey: ['session-file-grant', apiRequestRevision(), sessionId, path],
    queryFn: ({ signal }) => grantSessionFileUrl(sessionId, path, signal),
    enabled: Boolean(path && !effectiveCloudRunId(sessionId, cloudRunId) && cachedApiAuthToken()),
    staleTime: 4 * 60_000,
    retry: false,
  })
}

export async function sessionFileDownloadUrl(sessionId: string, path: string, cloudRunId?: string): Promise<string> {
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  if (runId) {
    return cloudRunFileDownloadUrl(runId, path)
  }
  const url = cachedApiAuthToken() ? await grantSessionFileUrl(sessionId, path) : sessionFileRawUrl(sessionId, path)
  return url + '&download=1'
}

export function activePluginAssetOrigin(cloudRunId?: string): string {
  if (cloudRunId) {
    const configured = import.meta.env?.VITE_JAZ_CLOUD_ASSET_ORIGIN?.trim()
    return sanitizeAssetOrigin(configured || 'https://storage.googleapis.com')
  }
  return sanitizeAssetOrigin(backendTransportUrl(`${apiBaseUrl()}/`))
}

export async function grantSessionAsset(
  sessionId: string,
  relpath: string,
  signal?: AbortSignal,
  cloudRunId?: string,
): Promise<ResolvedAsset> {
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  if (runId) {
    return grantCloudRunAsset(runId, relpath, signal)
  }
  const wire = await post<AssetGrantWire>(
    `/v1/sessions/${encodeURIComponent(sessionId)}/assets/grant`,
    { path: relpath },
    signal,
  )
  const rawUrl = wire.url?.trim() ?? ''
  const resolved = rawUrl.startsWith('/')
    ? resolveBackendUrl(rawUrl, apiBaseUrl(), 'grantSessionAsset')
    : rawUrl
  if (!resolved || !secureBackendConnection(resolved)) {
    throw new Error('Asset grant URL must use HTTPS or loopback')
  }
  return normalizeAssetGrant(wire, backendTransportUrl(resolved))
}

export function sessionAttachmentUrl(sessionId: string, attachmentId: string): string {
  return apiEmbeddedGetUrl(
    `/v1/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`,
  )
}

export async function uploadSessionAttachment(sessionId: string, file: File, signal?: AbortSignal): Promise<Attachment> {
  const form = new FormData()
  // Electron's local protocol can fail to forward a File restored from a draft.
  form.append('file', file.slice(0, file.size, file.type), file.name)
  const res = await apiFetch(`/v1/sessions/${sessionId}/attachments`, {
    method: 'POST',
    body: form,
    signal,
  })
  return readAPIResponse<Attachment>(res)
}

export function uploadSessionFile(
  sessionId: string,
  file: File,
  opts: { cloudRunId?: string; signal?: AbortSignal } = {},
): Promise<Attachment> {
  return opts.cloudRunId
    ? uploadCloudFile(opts.cloudRunId, file, { signal: opts.signal })
    : uploadSessionAttachment(sessionId, file, opts.signal)
}

export async function markSessionSeen(
  sessionId: string,
  opts: { isCloud: boolean; unread?: boolean; lastReadSeq?: number; readOnly?: boolean },
): Promise<boolean> {
  if (opts.isCloud) {
    if (opts.readOnly || !opts.unread) return false
    await updateThreadUserState(sessionId, { last_read_seq: opts.lastReadSeq || 1, unread: false }).catch(() => {})
    return true
  }
  await markThreadSeen(sessionId)
  return true
}

// Configured ACP agents the new-thread page can offer as a runtime. Resilient
// by design: any failure (older backend without the route, no agents) yields an
// empty list so the runtime selector simply doesn't appear.
export const acpAgentsQuery = queryOptions({
  queryKey: keys.acpAgents,
  queryFn: async () => {
    try {
      const data = await get<{ agents: string[] | null }>('/v1/acp/agents')
      return data.agents ?? []
    } catch {
      return []
    }
  },
})

export const dailyUsageQuery = (window: UsageWindow = { days: 30 }) => {
  const timezone = usageTimezone()
  return queryOptions({
    queryKey: keys.usageDaily(window, timezone),
    queryFn: async (): Promise<DailyUsage[]> => {
      const params = usageParams(window, timezone)
      const data = await get<{ days: DailyUsage[] | null }>(`/v1/usage/daily?${params}`)
      return data.days ?? []
    },
    staleTime: 60_000,
    refetchOnMount: 'always',
    refetchInterval: 300_000,
  })
}

function usageParams(window: UsageWindow, timezone: string): URLSearchParams {
  const params = new URLSearchParams('days' in window ? { days: String(window.days) } : window)
  if (timezone) params.set('timezone', timezone)
  else params.set('tz_offset_minutes', String(new Date().getTimezoneOffset()))
  return params
}

function usageTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
}

export interface FilesystemDir {
  name: string
  path: string
  git: boolean
}

export function createFilesystemDir(parent: string, name: string): Promise<{ path: string }> {
  return post<{ path: string }>('/v1/filesystem/dirs', { parent, name })
}

export const filesystemDirsQuery = (path: string) => queryOptions({
  queryKey: keys.filesystemDirs(path),
  retry: false,
  queryFn: async ({ signal }) => {
    const data = await get<{ path: string; parent?: string; git?: boolean; dirs: FilesystemDir[] | null }>(
      `/v1/filesystem/dirs?path=${encodeURIComponent(path)}`, { signal },
    )
    return { path: data.path, parent: data.parent ?? '', git: data.git ?? false, dirs: data.dirs ?? [] }
  },
})

export interface WorkspaceFileEntry {
  path: string
  dir: boolean
}

export interface WorkspaceFileIndex {
  root: string
  entries: WorkspaceFileEntry[]
  truncated: boolean
}

// Shallow file/dir index of a session directory for the composer's @-mention
// picker. `root` echoes the server-resolved absolute directory so tagged
// entries can expand to full paths. Resilient: any failure (older backend
// without the route) yields an empty index so @ is simply inert. The short
// staleTime avoids per-keystroke refetches while the menu is open but still
// picks up files the agent just created on the next mention.
export const workspaceFilesQuery = (path: string) =>
  queryOptions({
    queryKey: keys.workspaceFiles(path),
    queryFn: async (): Promise<WorkspaceFileIndex> => {
      try {
        const data = await get<{
          root: string
          entries: WorkspaceFileEntry[] | null
          truncated?: boolean
        }>(`/v1/workspace/files?path=${encodeURIComponent(path)}`)
        return { root: data.root, entries: data.entries ?? [], truncated: data.truncated ?? false }
      } catch {
        return { root: '', entries: [], truncated: false }
      }
    },
    staleTime: 30_000,
  })

export { sessionRepoQuery } from '@/lib/api/threadRepo'

export const sessionFileQuery = (id: string, path: string, cloudRunId?: string) => {
  const runId = effectiveCloudRunId(id, cloudRunId)
  return queryOptions({
    queryKey: runId ? [...keys.sessionFile(id, path), 'cloud', runId] : keys.sessionFile(id, path),
    queryFn: ({ signal }) => readSessionFile(id, path, signal, runId),
    staleTime: 15_000,
  })
}

export function readSessionFile(
  id: string,
  path: string,
  signal?: AbortSignal,
  cloudRunId?: string,
): Promise<SessionFileRead> {
  const runId = effectiveCloudRunId(id, cloudRunId)
  if (runId) {
    return readCloudRunFile(runId, path, signal)
  }
  return get<SessionFileRead>(`/v1/sessions/${id}/file?path=${encodeURIComponent(path)}`, { signal })
}

// Publishes the session's current branch to its remote (git push -u) and
// returns the refreshed repo state; Create PR calls this first when the
// branch has no upstream yet.
export function pushSessionRepoBranch(id: string): Promise<RepoInfo> {
  return post<RepoInfo>(`/v1/sessions/${id}/repo/push`)
}

// Stages and commits everything in the session's working directory; the
// backend defaults the message to the session title.
export function commitSessionRepo(id: string, message?: string): Promise<RepoInfo> {
  return post<RepoInfo>(`/v1/sessions/${id}/repo/commit`, message ? { message } : {})
}

// Commits the worktree's outstanding work on its branch and merges that
// branch into the repo's main checkout. `moved` reports whether the session's
// cwd followed — false for ACP agents bound to
// their spawn cwd. Conflicting merges are aborted server-side and surface as
// errors; the main checkout is never left mid-merge.
export function mergeSessionRepo(
  id: string,
): Promise<{ cwd: string; moved: boolean; info: RepoInfo }> {
  return post<{ cwd: string; moved: boolean; info: RepoInfo }>(`/v1/sessions/${id}/repo/merge`)
}

export function mergeFromMainSessionRepo(id: string): Promise<RepoInfo> {
  return post<RepoInfo>(`/v1/sessions/${id}/repo/merge-from-main`)
}

export function restoreSessionWorktree(id: string): Promise<RepoInfo> {
  return post<RepoInfo>(`/v1/sessions/${id}/repo/restore-worktree`)
}

export async function setSessionArchived(id: string, archived: boolean): Promise<Session> {
  if (isCloudApiSession()) {
    await updateThreadUserState(id, { archived })
    const session = await getSession(id)
    return { ...session, archived }
  }
  return post<Session>(`/v1/sessions/${id}/${archived ? 'archive' : 'unarchive'}`)
}

export async function setSessionPinned(id: string, pinned: boolean): Promise<Session> {
  if (isCloudApiSession()) {
    await updateThreadUserState(id, { pinned })
    const session = await getSession(id)
    return { ...session, pinned }
  }
  return post<Session>(`/v1/sessions/${id}/${pinned ? 'pin' : 'unpin'}`)
}

export async function setSessionTitle(id: string, title: string, isCloud = false): Promise<Session> {
  if (isCloud || isCloudApiSession()) {
    return cloudThreadToSession(await patchCloudThread(id, { title }))
  }
  return post<Session>(`/v1/sessions/${id}/rename`, { title })
}

export function moveSessionToSpace(id: string, spaceId: string): Promise<unknown> {
  return patch(threadPath(id), { space_id: spaceId })
}

export async function deleteSession(id: string): Promise<{ deleted: boolean; id: string }> {
  return deleteCloudThread(id)
}

// Stops the in-flight turn server-side (turns survive closed streams).
export function cancelSession(id: string, isCloud = false): Promise<{ ok: boolean }> {
  if (isCloud || isCloudApiSession()) {
    return cancelCloudThread(id)
  }
  return post<{ ok: boolean }>(`/v1/sessions/${id}/cancel`)
}

export function clearSessionGoal(id: string): Promise<void> {
  return del<void>(`/v1/sessions/${id}/goal`)
}

export function compactSession(id: string): Promise<{ ok: boolean; acp_state?: string }> {
  return post<{ ok: boolean; acp_state?: string }>(`/v1/sessions/${id}/compact`)
}

export type QueueMutation = { op: 'append'; message: QueuedMessageInput } | ThreadQueueMutation

export function queuedMessages(result: Queue): QueuedMessage[] {
  return result.queue.map((turn) => ({ ...turn.message, text: turn.message.text ?? '', id: turn.id }))
}

export const sessionQueueQuery = (id: string, localOnly = false) =>
  queryOptions({
    queryKey: keys.sessionQueue(id, localOnly),
    queryFn: async ({ signal }) =>
      (await get<Queue | undefined>(threadPath(id, '/queue') + (localOnly ? '?local_only=1' : ''), { signal })) ?? null,
  })

type QueueMutationResult =
  | { kind: 'canonical'; queue?: Queue }
  | { kind: 'legacy'; session: Session }

export async function mutateSessionQueue(
  id: string,
  mutation: QueueMutation,
  { isCloud, scope, clientRequestId }: { isCloud?: boolean; scope?: 'local' | 'cloud'; clientRequestId?: string } = {},
): Promise<QueueMutationResult> {
  const cloud = isCloud || isCloudApiSession()
  if (cloud && mutation.op === 'append' && !mutation.message.action) {
    const { attachment_ids, ...message } = mutation.message
    await submitThreadTurn(id, { ...message, client_request_id: clientRequestId, uploads: attachment_ids?.map((id) => ({ id })) })
    return { kind: 'canonical' }
  }
  if (threadCapabilities(cloud).queue_mutations) {
    if (mutation.op !== 'append') {
      const suffix = scope ? `?local_only=${scope === 'local' ? '1' : '0'}` : ''
      const queue = await post<Queue | undefined>(threadPath(id, '/queue') + suffix, mutation)
      return { kind: 'canonical', queue }
    }
    if (!mutation.message.action) {
      await submitThreadTurn(id, { ...mutation.message, client_request_id: clientRequestId })
      return { kind: 'canonical' }
    }
  }
  if (cloud) {
    throw new Error('This server does not support editing the queue')
  }
  return { kind: 'legacy', session: await post<Session>(legacySessionPath(id, '/queue'), mutation) }
}

export function answerSessionInteractiveResponse(
  id: string,
  input: {
    request_id?: string
    option_id?: string
    text?: string
    plan_requested?: boolean
    parent_visible?: boolean
    answers?: Record<string, { answers: string[] }>
  },
): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>(`/v1/sessions/${id}/interactive-response`, input)
}

export async function listRegularSessions(signal?: AbortSignal): Promise<Session[]> {
  const data = await get<{ threads?: (Session | CloudThread)[] | null } | (Session | CloudThread)[]>(threadPath(), { signal })
  const threads = Array.isArray(data) ? data : data.threads ?? []
  return threads.filter((thread) => !thread.source_type?.trim()).map(threadSession)
}

export const sidebarSessionsQuery = queryOptions({
  queryKey: keys.sidebarSessions,
  queryFn: async ({ signal }) => {
    if (isCloudApiSession() || threadCapabilities().pagination) {
      return (await listRegularSessions(signal)).filter((session) => !session.archived)
    }
    const { sessions } = await get<{ sessions: Session[] | null }>('/v1/sessions?include_children=true', { signal })
    return sessions ?? []
  },
  // Tighten the poll while a thread is running so status dots stay live.
  refetchInterval: (query) => {
    if (hasLiveInvalidations('local')) return false
    return query.state.data?.some((session) => session.status === 'running') ? 3_000 : 15_000
  },
})

// Stored events carry only the acp session id and slug; session-constant
// labels arrive once per response in acp_meta. Fold them back onto events here
// so the rest of the app keeps the single contract: labels live on event.acp.
type SessionMessagesResponse = Omit<SessionMessages, 'messages' | 'events'> & {
  messages: ChatMessage[] | null
  events: SessionEvent[] | null
  queue?: Queue['queue'] | null
  server_head?: number
}

function hydrateEventLabels(data: SessionMessagesResponse): SessionEvent[] {
  return (data.events ?? []).map((event) => {
    const named = event.acp ? data.acp_meta?.[event.acp.id] : undefined
    if (!named) return event
    return {
      ...event,
      acp: {
        ...event.acp!,
        title: event.acp!.title || named.title,
        slug: event.acp!.slug || named.slug || '',
        model_provider: event.acp!.model_provider || named.model_provider,
        model: event.acp!.model || named.model,
        reasoning_effort: event.acp!.reasoning_effort || named.reasoning_effort,
      },
    }
  })
}

function normalizedSessionMessages(data: SessionMessagesResponse): SessionMessages {
  const { queue, server_head, ...history } = data
  return {
    ...history,
    server_head_seq: history.server_head_seq ?? server_head,
    messages: history.messages ?? [],
    events: hydrateEventLabels(history),
    cloud_queue: queue === undefined ? undefined : queuedMessages({ queue: queue ?? [] }),
  }
}

type CloudHistoryMirror = { pages: [SessionMessagesResponse, ...SessionMessagesResponse[]]; checkpoint: boolean }
type CloudHistoryStart = SessionMessages | { pages: [SessionMessages, ...SessionMessages[]]; checkpoint: boolean }

export async function getLatestThreadHistory(id: string, preferMirror: boolean, signal: AbortSignal): Promise<CloudHistoryStart> {
  const path = threadPath(id, '/messages') + `?limit=200${preferMirror ? '&prefer_mirror=1' : ''}`
  const data = await get<SessionMessagesResponse | CloudHistoryMirror>(path, { signal })
  if (!('pages' in data)) return normalizedSessionMessages(data)
  const [base, ...deltas] = data.pages
  return { pages: [normalizedSessionMessages(base), ...deltas.map(normalizedSessionMessages)], checkpoint: data.checkpoint }
}

export async function getCloudHistoryDelta(id: string, after: number, history: SessionMessages, signal: AbortSignal): Promise<SessionMessages | undefined> {
  const params = new URLSearchParams({
    limit: '200', after_seq: String(after), history_revision: String(history.history_revision),
  })
  const headers = new Headers()
  if (history.history_view) params.set('history_view', history.history_view)
  else if (history.metadata_etag) headers.set('If-None-Match', history.metadata_etag)
  else headers.set('If-None-Match', history.history_etag ?? '"jaz-history"')
  const response = await apiFetch(threadPath(id, '/messages') + `?${params}`, { headers, signal })
  if (response.status === 304) return undefined
  const historyPage = normalizedSessionMessages(await readAPIResponse<SessionMessagesResponse>(response))
  if (!historyPage.history_view) historyPage.history_etag = response.headers.get('ETag') ?? undefined
  return historyPage
}

type SessionMessagesPageRequest = {
  beforeSeq?: number
  beforeMessageSeq?: number
  beforeEventSeq?: number
  historyRevision?: number
  turns?: number
}

export async function getSessionMessagesPage(
  id: string,
  page: SessionMessagesPageRequest = {},
  signal?: AbortSignal,
): Promise<SessionMessages> {
  const params = new URLSearchParams()
  const paged = threadCapabilities().pagination
  if (paged) {
    params.set('limit', '200')
    if (page.beforeSeq) params.set('before_seq', String(page.beforeSeq))
  } else {
    if (page.beforeMessageSeq) params.set('before_message_seq', String(page.beforeMessageSeq))
    if (page.beforeEventSeq) params.set('before_event_seq', String(page.beforeEventSeq))
  }
  if (page.historyRevision) params.set('history_revision', String(page.historyRevision))
  if (!paged && page.turns) params.set('turns', String(page.turns))
  const path = threadReadPath(id, '/messages', 'pagination')
  const query = params.size ? `?${params.toString()}` : ''
  const data = await get<SessionMessagesResponse>(path + query, { signal })
  return normalizedSessionMessages(data)
}

export const sessionMessagesQuery = (id: string) =>
  queryOptions({
    queryKey: keys.sessionMessages(id),
    queryFn: ({ signal }) => getSessionMessagesPage(id, {}, signal),
  })

export const sessionOverviewQuery = (id: string) =>
  queryOptions({
    queryKey: keys.sessionOverview(id),
    queryFn: ({ signal }) => get<SessionOverview>(`/v1/sessions/${id}/overview`, { signal }),
    refetchInterval: (query) => query.state.data?.plugin_views?.some((view) => view.reference) ? 5000 : false,
  })

export const healthQuery = queryOptions({
  queryKey: keys.health,
  queryFn: () => get<HealthResponse>('/health'),
  retry: false,
  refetchInterval: (query) => (query.state.status === 'error' ? 3_000 : 30_000),
})
