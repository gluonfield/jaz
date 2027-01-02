import { playbackFormat, type FileReference } from '@shared/fileReader'
import { hasLiveInvalidations } from '@/lib/query/liveInvalidations'
import { newThreadRequestID, threadCapabilities, threadPath, updateThreadUserState } from '@/lib/api/canonicalThreads'
import type { CancelReceipt, CreateThread, DeleteReceipt, InitialMessage, InputResult, Queue, QueueMutation, SteerTurn, Thread, ThreadList, ThreadPatch } from '@/lib/api/canonicalThreadTypes'
export type { QueueMutation } from '@/lib/api/canonicalThreadTypes'
import { totalUsageTokens } from '@/lib/usageDaily'
import type { UsageWindow } from '@/lib/usageWindow'
import { ApiError, readAPIResponse } from '@/lib/api/response'
import { queryOptions } from '@tanstack/react-query'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import { request } from '@/lib/api/client'
import { readHTMLFile, sanitizeAssetOrigin, type HTMLFile, type ResolvedAsset } from '@/lib/artifacts'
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
  isCloudApiWorkspace,
  patch,
  post,
  put,
  resolveBackendUrl,
  secureBackendConnection,
} from './client'
import { markThreadSeen } from './feed'
import {
  fetchCloudRunFile,
  cloudRunFileDownloadUrl,
  cloudRunFileUrl,
  grantCloudRunAsset,
  normalizeAssetGrant,
  normalizeCloudRunRelpath,
  readCloudRunFile,
  sha256Hex,
  uploadCloudFile,
  type AssetGrantWire,
} from './cloudUploads'
import { cloudThreadToSession } from './cloudThreads'
import {
  type Attachment,
  type ChatMessage,
  type DailyUsage,
  type HealthResponse,
  type RepoInfo,
  type SessionFileRead,
  type Session,
  type SessionEvent,
  type SessionMessages,
  type SessionOverview,
} from './types'

export interface CreateSessionInput extends Omit<CreateThread, 'initial_message' | 'idempotency_key' | 'client_message_id'> {
  cloud_workspace_id?: string
}

type OpeningThreadInput = { message?: InitialMessage; requestId: string }

export function usesCloudThread(input: CreateSessionInput): boolean {
  return isCloudApiWorkspace() || input.backend === 'cloud'
}

export function createsWithOpeningTurn(input: CreateSessionInput): boolean {
  const deferredLocalConfig = Object.keys(input.config_options ?? {}).length > 0
  return !deferredLocalConfig && Boolean(threadCapabilities(usesCloudThread(input)).create_with_initial_message)
}

function threadSession(thread: Session | Thread): Session {
  return 'slug' in thread ? thread : cloudThreadToSession(thread)
}

export async function createSession(input: CreateSessionInput = {}, opening?: OpeningThreadInput): Promise<Session> {
  const directCloud = isCloudApiSession()
  if ('execution_mode' in input || (directCloud && input.cloud_credential_profile_id)) {
    throw new Error('This execution choice is unavailable. Choose a model in the current workspace.')
  }
  const { config_options, cloud_workspace_id, ...payload } = input
  const outgoing: CreateThread = directCloud ? {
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
    environment_id: input.environment_id,
    git_repos: input.git_repos,
  } : payload
  const init = {
    method: 'POST',
    headers: { ...cloudWorkspaceHeaders(cloud_workspace_id), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...outgoing,
      executor_target: input.executor_target ?? input.machine_id,
      ...(opening ? {
        initial_message: opening.message,
        idempotency_key: opening.requestId,
        client_message_id: opening.requestId,
      } : {}),
    }),
  }
  const session = threadSession(await request<Session | Thread>(threadPath(), init))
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
  return threadSession(await get<Session | Thread>(threadPath(id), { signal }))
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

// SSE supplies live events. Let inactive threads expire on the same schedule as their history.
export const sessionEventsQuery = (id: string) =>
  queryOptions<SessionEvent[]>({
    queryKey: keys.sessionEvents(id),
    queryFn: () => [],
    initialData: [],
    staleTime: Infinity,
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

// Keep the path and the upload identity together at every reader boundary.
// Plain paths still refer to live files.
type FileTarget = string | FileReference

function fileTarget(file: FileTarget): FileReference {
  return typeof file === 'string' ? { path: file } : file
}

async function sessionFileResponse(sessionId: string, file: FileTarget, signal?: AbortSignal, runId?: string, headers?: HeadersInit) {
  const { path, inputId } = fileTarget(file)
  const response = runId
    ? await fetchCloudRunFile(runId, path, { signal, headers, inputId })
    : await apiFetch(sessionFilePath(sessionId, path), { signal, headers })
  if (!response.ok) await readAPIResponse(response)
  return response
}

export async function sessionFileBytes(sessionId: string, file: FileTarget, signal?: AbortSignal, cloudRunId?: string) {
  const response = await sessionFileResponse(sessionId, file, signal, effectiveCloudRunId(sessionId, cloudRunId))
  return response.arrayBuffer()
}

export async function sessionFileUpdate(sessionId: string, file: FileTarget, { signal, cloudRunId, version, maxBytes }: {
  signal?: AbortSignal
  cloudRunId?: string
  version?: string
  maxBytes: number
}) {
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  // Cloud signs GET requests. A single-byte range works across redirects without a HEAD grant.
  const probe = version && !version.startsWith('sha256:')
  let response = await sessionFileResponse(sessionId, file, signal, runId, probe ? { Range: 'bytes=0-0' } : undefined)
  if (probe && response.headers.get('ETag') === version) {
    await response.body?.cancel()
    return null
  }
  if (response.status === 206) {
    await response.body?.cancel()
    response = await sessionFileResponse(sessionId, file, signal, runId)
  }
  const bytes = await readPreviewBytes(response, maxBytes)
  const tag = response.headers.get('ETag') || 'sha256:' + await sha256Hex(bytes)
  return tag === version ? null : { bytes, version: tag }
}

async function readPreviewBytes(response: Response, maxBytes: number) {
  const tooLarge = 'This file is too large to preview.'
  if (Number(response.headers.get('Content-Length')) > maxBytes) {
    await response.body?.cancel()
    throw new Error(tooLarge)
  }
  const bounded = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      maxBytes -= chunk.byteLength
      if (maxBytes < 0) throw new Error(tooLarge)
      controller.enqueue(chunk)
    },
  }))
  return new Response(bounded).arrayBuffer()
}

export async function localSessionPDFBlob(sessionId: string, path: string, signal?: AbortSignal): Promise<Blob> {
  const blob = await (await sessionFileResponse(sessionId, path, signal)).blob()
  return blob.slice(0, blob.size, 'application/pdf')
}

export function sessionFileRawUrl(sessionId: string, file: FileTarget, cloudRunId?: string): string {
  const { path, inputId } = fileTarget(file)
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  if (runId) {
    return cloudRunFileUrl(runId, path, inputId)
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

export function sessionFileGrantQuery(sessionId: string, file: FileTarget, cloudRunId?: string) {
  const { path, inputId } = fileTarget(file)
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  return queryOptions({
    queryKey: ['session-file-grant', apiRequestRevision(), ...sessionFileKey(sessionId, file, runId)],
    queryFn: async ({ signal }) => runId
      ? (await grantCloudRunAsset(runId, path, signal, inputId)).url
      : grantSessionFileUrl(sessionId, path, signal),
    enabled: Boolean(path && (runId ? playbackFormat(path) : cachedApiAuthToken())),
    staleTime: 4 * 60_000,
    retry: false,
  })
}

export async function sessionFileDownloadUrl(sessionId: string, file: FileTarget, cloudRunId?: string): Promise<string> {
  const { path, inputId } = fileTarget(file)
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  if (runId) {
    return cloudRunFileDownloadUrl(runId, path, inputId)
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
  file: FileTarget,
  signal?: AbortSignal,
  cloudRunId?: string,
): Promise<ResolvedAsset> {
  const { path: relpath, inputId } = fileTarget(file)
  const runId = effectiveCloudRunId(sessionId, cloudRunId)
  if (runId) {
    return grantCloudRunAsset(runId, relpath, signal, inputId)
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

export function uploadSessionFiles(sessionId: string, files: File[], cloudRunId?: string, signal?: AbortSignal) {
  return Promise.all(files.map((file) => uploadSessionFile(sessionId, file, { cloudRunId, signal })))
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
      try {
        return await fetchDailyUsage(window, timezone)
      } catch (error) {
        if (!('days' in window && window.days === 'all' && error instanceof ApiError && error.status === 400)) throw error
        // Servers from before all-time usage reject days=all. Their longest
        // window is a year, charted from its first day of use.
        const year = await fetchDailyUsage({ days: 365 }, timezone)
        return year.slice(Math.max(0, year.findIndex((day) => totalUsageTokens(day.usage) > 0)))
      }
    },
    staleTime: 60_000,
    refetchOnMount: 'always',
    refetchInterval: 300_000,
  })
}

async function fetchDailyUsage(window: UsageWindow, timezone: string): Promise<DailyUsage[]> {
  const data = await get<{ days: DailyUsage[] | null }>(`/v1/usage/daily?${usageParams(window, timezone)}`)
  return data.days ?? []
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

export function listFilesystemDirs(path: string): Promise<{ path: string; parent: string; dirs: FilesystemDir[] }> {
  return get<{
    path: string
    parent?: string
    dirs: FilesystemDir[] | null
  }>(`/v1/filesystem/dirs?path=${encodeURIComponent(path)}`).then((data) => ({
    path: data.path,
    parent: data.parent ?? '',
    dirs: data.dirs ?? [],
  }))
}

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

export function sessionFileKey(id: string, file: FileTarget, runId?: string) {
  const { path, inputId } = fileTarget(file)
  const key = keys.sessionFile(id, path)
  if (!runId) return key
  return inputId ? [...key, 'cloud', runId, 'input', inputId] : [...key, 'cloud', runId]
}

export const sessionFileQuery = (id: string, file: FileTarget, cloudRunId?: string) => {
  const runId = effectiveCloudRunId(id, cloudRunId)
  return queryOptions({
    queryKey: sessionFileKey(id, file, runId),
    queryFn: ({ signal }) => readSessionFile(id, file, signal, runId),
    staleTime: 15_000,
  })
}

export function readSessionFile(
  id: string,
  file: FileTarget,
  signal?: AbortSignal,
  cloudRunId?: string,
): Promise<SessionFileRead> {
  const { path, inputId } = fileTarget(file)
  const runId = effectiveCloudRunId(id, cloudRunId)
  if (runId) {
    return readCloudRunFile(runId, path, signal, inputId)
  }
  return get<SessionFileRead>(`/v1/sessions/${id}/file?path=${encodeURIComponent(path)}`, { signal })
}

type SessionHTMLFile = HTMLFile & { path: string; etag: string | null }

export function sessionHTMLFileQuery(id: string, file: FileTarget, cloudRunId?: string, version?: string) {
  const runId = effectiveCloudRunId(id, cloudRunId)
  const { path } = fileTarget(file)
  return queryOptions({
    queryKey: [...sessionFileKey(id, file, runId), 'html', version],
    gcTime: 0,
    staleTime: version ? Infinity : 15_000,
    queryFn: async ({ signal, client, queryKey }): Promise<SessionHTMLFile | null> => {
      const response = await sessionFileResponse(id, file, signal, runId)
      if (response.status === 206) {
        await response.body?.cancel()
        throw new Error('The server returned an incomplete HTML page.')
      }
      const etag = response.headers.get('ETag')
      const previous = client.getQueryData<SessionHTMLFile | null>(queryKey)
      if (etag && etag === previous?.etag) {
        await response.body?.cancel()
        return previous
      }
      const html = await readHTMLFile(await response.blob())
      return html && { ...html, path: runId ? normalizeCloudRunRelpath(path) : path, etag }
    },
  })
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

export function setSessionArchived(id: string, archived: boolean) {
  return updateThreadUserState(id, { archived })
}

export function setSessionPinned(id: string, pinned: boolean) {
  return updateThreadUserState(id, { pinned })
}

async function patchThread(id: string, changes: ThreadPatch) {
  return threadSession(await patch<Session | Thread>(threadPath(id), changes))
}

export function setSessionTitle(id: string, title: string) {
  return patchThread(id, { title })
}

export function moveSessionToSpace(id: string, spaceId: string) {
  return patchThread(id, { space_id: spaceId })
}

export function deleteSession(id: string) {
  return del<DeleteReceipt>(threadPath(id))
}

export function cancelSession(id: string) {
  return post<CancelReceipt>(threadPath(id, '/cancel'), {})
}

export function clearSessionGoal(id: string): Promise<void> {
  return del<void>(`/v1/sessions/${id}/goal`)
}

export function compactSession(id: string): Promise<{ ok: boolean; acp_state?: string }> {
  return post<{ ok: boolean; acp_state?: string }>(`/v1/sessions/${id}/compact`)
}

export interface OutboxEntry {
  client_request_id: string
  text: string
  created_at: string
  error?: string
}

export type OutboxAction = 'retry' | 'discard'

export const sessionOutboxQuery = (id: string, session?: Session) =>
  queryOptions({
    queryKey: keys.sessionOutbox(id),
    enabled: Boolean(session && !isCloudApiSession() && session.backend !== 'cloud'),
    queryFn: ({ signal }) => get<OutboxEntry[]>(threadPath(id, '/outbox'), { signal }),
    refetchInterval: (query) => query.state.data?.some((entry) => !entry.error) ? 2_000 : false,
  })

export function mutateSessionOutbox(id: string, requestId: string, op: OutboxAction) {
  return post<OutboxEntry[]>(threadPath(id, '/outbox'), { op, client_request_id: requestId })
}

export const sessionQueueQuery = (id: string) =>
  queryOptions({
    queryKey: keys.sessionQueue(id),
    queryFn: ({ signal }) => get<Queue>(threadPath(id, '/queue'), { signal }),
  })

export function mutateSessionQueue(id: string, mutation: QueueMutation) {
  return post<Queue>(threadPath(id, '/queue'), mutation)
}

export async function answerSessionInteractiveResponse(
  id: string,
  input: {
    request_id?: string
    option_id?: string
    text?: string
    plan_requested?: boolean
    parent_visible?: boolean
    answers?: Record<string, { answers: string[] }>
  },
): Promise<void> {
  if (!isCloudApiWorkspace()) {
    await post(`/v1/sessions/${id}/interactive-response`, input)
    return
  }
  if (input.request_id && input.answers) {
    await post(threadPath(id, '/interactive-response'), input)
    return
  }
  const text = input.text?.trim()
  if (!text || input.request_id != null || input.option_id != null || input.answers != null) {
    throw new Error('This server only accepts text replies to an active turn.')
  }
  const body: SteerTurn = {
    client_request_id: newThreadRequestID(),
    mode: 'steer',
    text,
    plan_requested: input.plan_requested,
  }
  await post<InputResult>(threadPath(id, '/steer'), body)
}

export async function sessionPage(signal: AbortSignal, params = new URLSearchParams({ archived: 'false' })) {
  const { threads, next_cursor } = await get<ThreadList>(`${threadPath()}?${params}`, { signal })
  return { sessions: threads.map(threadSession), next_cursor }
}

export const sidebarSessionsQuery = queryOptions({
  queryKey: keys.sidebarSessions,
  queryFn: async ({ signal }) => (await sessionPage(signal)).sessions,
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
  return { ...data, messages: data.messages ?? [], events: hydrateEventLabels(data) }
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

export async function getThreadHistoryDelta(id: string, history: SessionMessages, signal: AbortSignal): Promise<SessionMessages | undefined> {
  const params = new URLSearchParams({
    limit: '200',
    after_seq: String(history.replay_cursor),
    history_revision: String(history.history_revision),
    history_view: history.history_view,
  })
  const response = await apiFetch(threadPath(id, '/messages') + `?${params}`, { signal })
  if (response.status === 304) return undefined
  return normalizedSessionMessages(await readAPIResponse<SessionMessagesResponse>(response))
}

export async function getSessionMessagesPage(
  id: string,
  before?: Pick<SessionMessages, 'oldest_seq' | 'history_revision'>,
  signal?: AbortSignal,
): Promise<SessionMessages> {
  const params = new URLSearchParams({ limit: '200' })
  if (before) {
    params.set('before_seq', String(before.oldest_seq))
    params.set('history_revision', String(before.history_revision))
  }
  return normalizedSessionMessages(await get<SessionMessagesResponse>(threadPath(id, '/messages') + `?${params}`, { signal }))
}

export const sessionMessagesQuery = (id: string) =>
  queryOptions({
    queryKey: keys.sessionMessages(id),
    queryFn: ({ signal }) => getSessionMessagesPage(id, undefined, signal),
  })

async function cloudThreadOverview(id: string, signal: AbortSignal): Promise<SessionOverview> {
  const params = new URLSearchParams({ parent_id: id, include_sourced: 'true' })
  type ChildThread = Thread & { parent_thread_id?: string }
  const { threads } = await get<{ threads: ChildThread[] }>(`${threadPath()}?${params}`, { signal })
  return {
    threads: threads
      .filter((child) => child.parent_thread_id === id && !child.archived)
      .filter((child) => !child.source_type || (child.source_type === 'bot_worker' && child.source_id !== id))
      .map((child) => ({
        id: child.id,
        slug: child.id,
        title: child.title,
        acp_agent: child.runtime_ref?.agent ?? '',
        model: child.model,
        reasoning_effort: child.reasoning_effort,
        state: child.status,
        updated_at: child.updated_at,
      })),
    subagents: [],
  }
}

export const sessionOverviewQuery = (id: string, cloud = false) =>
  queryOptions({
    queryKey: cloud ? [...keys.sessionOverview(id), 'cloud'] : keys.sessionOverview(id),
    queryFn: ({ signal }) => cloud
      ? cloudThreadOverview(id, signal)
      : get<SessionOverview>(`/v1/sessions/${id}/overview`, { signal }),
    refetchInterval: (query) => cloud || query.state.data?.plugin_views?.some((view) => view.reference) ? 5000 : false,
  })

export const healthQuery = queryOptions({
  queryKey: keys.health,
  queryFn: () => get<HealthResponse>('/health'),
  retry: false,
  refetchInterval: (query) => (query.state.status === 'error' ? 3_000 : 30_000),
})
