import { useSyncExternalStore } from 'react'
import {
  beginPendingOidcLogin,
  consumePendingOidcLogin,
  launchOidcBrowserFlow,
  parseOidcCallbackUrl,
  validateOidcCallback,
} from '@/lib/api/cloudAuth'
import {
  ApiError,
  apiBaseUrl,
  get,
  isCloudApiSession,
  normalizeBaseUrl,
  post,
  secureBackendConnection,
  setApiWorkspaceID,
  suspendWorkspaceRequests,
} from '@/lib/api/client'
import type { CloudUser, OrgIcon, ServerCapabilities } from '@/lib/api/serverTypes'
import { clientRuntime } from '@/lib/clientRuntime'
import { LOCAL_WORKSPACE_ID } from '@/lib/cloudWorkspaceDisplay'
import { fetchServerDiscovery } from '@/lib/connectionProbe'
import { keys, WORKSPACE_QUERY_ROOTS } from '@/lib/query/keys'
import { queryClient } from '@/lib/query/queryClient'

export { LOCAL_WORKSPACE_ID }

export type CloudAccountStatus = 'disconnected' | 'checking' | 'connected'

export interface CloudWorkspaceSummary {
  id: string
  url: string
  org_id?: string
  org_name?: string
  org_icon?: OrgIcon
  email?: string
  display_name?: string
  role?: string
  oidc_login_url?: string
  capabilities?: ServerCapabilities
  connected_at?: string
  last_sync_at?: string
  last_error?: string
}

export interface CloudAccountState {
  loaded: boolean
  status: CloudAccountStatus
  activeWorkspaceId: string
  workspaces: CloudWorkspaceSummary[]
  url: string
  user: CloudUser | null
  error: string | null
  oidcLoginUrl: string
  capabilities: ServerCapabilities
  lastSyncAt: string
}

export interface BackendCloudStatus {
  active_workspace_id?: string
  connected: boolean
  status: string
  url?: string
  user?: CloudUser | null
  oidc_login_url?: string
  capabilities?: ServerCapabilities
  connected_at?: string
  last_sync_at?: string
  last_error?: string
  workspaces?: CloudWorkspaceSummary[]
}

const EMPTY_STATE: CloudAccountState = {
  loaded: false,
  status: 'disconnected',
  activeWorkspaceId: LOCAL_WORKSPACE_ID,
  workspaces: [],
  url: '',
  user: null,
  error: null,
  oidcLoginUrl: '',
  capabilities: {},
  lastSyncAt: '',
}

let state: CloudAccountState = { ...EMPTY_STATE }
let attemptSeq = 0
let activeController: AbortController | null = null
const listeners = new Set<() => void>()

function setState(next: Partial<CloudAccountState>): void {
  state = { ...state, ...next }
  setApiWorkspaceID(state.activeWorkspaceId === LOCAL_WORKSPACE_ID ? '' : state.activeWorkspaceId)
  for (const listener of listeners) {
    listener()
  }
}

export function useCloudAccount(): CloudAccountState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
    () => state,
  )
}

export function currentCloudAccount(): CloudAccountState {
  return state
}

function parseBackendStatus(res: BackendCloudStatus): CloudAccountState {
  const workspaces = Array.isArray(res.workspaces) ? res.workspaces : []
  return {
    loaded: true,
    status: res.connected ? 'connected' : 'disconnected',
    activeWorkspaceId: res.active_workspace_id || (res.connected ? workspaces[0]?.id || '' : LOCAL_WORKSPACE_ID),
    workspaces,
    url: res.url ?? '',
    user: res.connected ? res.user ?? null : null,
    error: res.last_error || null,
    oidcLoginUrl: res.oidc_login_url || (res.connected ? '/v1/auth/login' : ''),
    capabilities: res.capabilities ?? {},
    lastSyncAt: res.last_sync_at ?? '',
  }
}

function clearWorkspaceQueries(): void {
  queryClient.removeQueries({ queryKey: keys.cloud })
  for (const queryKey of WORKSPACE_QUERY_ROOTS) {
    queryClient.removeQueries({ queryKey })
  }
}

function refreshWorkspaceQueries(connected: boolean): void {
  if (connected) void queryClient.invalidateQueries({ queryKey: keys.cloud })
  else queryClient.removeQueries({ queryKey: keys.cloud })
  for (const queryKey of WORKSPACE_QUERY_ROOTS) {
    void queryClient.invalidateQueries({ queryKey })
  }
}

function beginAttempt(): { seq: number; controller: AbortController } {
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  attemptSeq += 1
  return { seq: attemptSeq, controller }
}

function isCurrent(seq: number, controller: AbortController): boolean {
  return attemptSeq === seq && !controller.signal.aborted
}

function commitBackendStatus(
  res: BackendCloudStatus,
  source: 'load' | 'sign-in' | 'refresh' | 'sign-out',
): void {
  const next = parseBackendStatus(res)
  const workspaceChanged = state.activeWorkspaceId !== next.activeWorkspaceId
  const accessChanged = (state.status === 'connected') !== res.connected
  const reset = workspaceChanged || accessChanged || source === 'sign-in'
  if (reset) clearWorkspaceQueries()
  setState(next)
  if (!reset && (!res.connected || source === 'refresh')) {
    refreshWorkspaceQueries(res.connected)
  }
}

export function resetCloudAccountState(): void {
  activeController?.abort()
  activeController = null
  attemptSeq += 1
  setState({ ...EMPTY_STATE })
}

export async function refreshCloudAccountStatus(): Promise<void> {
  if (!clientRuntime.capabilities.localBackend || isCloudApiSession() || !apiBaseUrl()) return
  const { seq, controller } = beginAttempt()
  try {
    const res = await get<BackendCloudStatus>('/v1/cloud/status', { signal: controller.signal, scope: 'session' })
    if (!isCurrent(seq, controller)) return
    commitBackendStatus(res, 'load')
    // A stored workspace is as old as its last sync, which brings its role and
    // capabilities up to date.
    if (!res.connected) return
    const synced = await post<BackendCloudStatus>('/v1/cloud/sync', undefined, controller.signal, 'session').catch(() => null)
    if (synced && isCurrent(seq, controller)) commitBackendStatus(synced, 'load')
  } catch {
    if (!isCurrent(seq, controller)) return
    setState({ loaded: true })
  }
}

export async function attachCloudSignIn(baseUrl: string, oidcLoginUrl?: string): Promise<string | null> {
  const origin = normalizeBaseUrl(baseUrl)
  if (!origin || !secureBackendConnection(origin)) {
    return 'Jaz Cloud connections require HTTPS'
  }
  let loginPath = oidcLoginUrl?.trim() ?? ''
  if (!loginPath) {
    const discovery = await fetchServerDiscovery(origin)
    if (!discovery.ok) return discovery.error
    if (discovery.mode !== 'cloud' && discovery.auth !== 'oidc') {
      return 'This server is not a Jaz Cloud workspace'
    }
    loginPath = discovery.oidcLoginUrl || '/v1/auth/login'
  }
  const pending = beginPendingOidcLogin(origin, Date.now, 'attached')
  setState(
    state.status === 'connected'
      ? { error: null }
      : { url: origin, error: null, oidcLoginUrl: loginPath },
  )
  await launchOidcBrowserFlow(origin, loginPath, pending)
  return null
}

export async function completeAttachedOidcCallback(
  rawCallbackUrl: string,
  options: { passive?: boolean } = {},
): Promise<string | null> {
  const parsed = parseOidcCallbackUrl(rawCallbackUrl)
  if (!parsed.code && !parsed.token) {
    return options.passive ? null : 'Callback did not include an authorization code or session token'
  }
  const pending = consumePendingOidcLogin()
  if (!pending && options.passive) {
    return null
  }
  const validated = validateOidcCallback(rawCallbackUrl, pending)
  if (!validated.ok) {
    if (!options.passive) {
      setState({
        ...(state.status !== 'connected' ? { status: 'disconnected' } : {}),
        error: validated.error,
      })
    }
    return validated.error
  }

  const wasConnected = state.status === 'connected'
  const { seq, controller } = beginAttempt()
  setState(wasConnected ? { error: null } : { status: 'checking', url: validated.server, error: null })
  try {
    const res = await post<BackendCloudStatus>(
      '/v1/cloud/connect',
      {
        url: validated.server,
        ...(validated.code ? { code: validated.code, code_verifier: validated.codeVerifier } : {}),
        ...(validated.token ? { token: validated.token } : {}),
      },
      controller.signal,
      'session',
    )
    if (!isCurrent(seq, controller)) return null
    commitBackendStatus(res, 'sign-in')
    return null
  } catch (error) {
    if (!isCurrent(seq, controller)) return null
    const message = error instanceof Error ? error.message : 'Jaz Cloud sign-in failed'
    setState({
      ...(wasConnected ? {} : { status: 'disconnected' }),
      error: message,
    })
    return message
  }
}

let workspaceSwitch: Promise<string | null> | undefined

export async function waitForWorkspaceSelection(): Promise<void> {
  while (workspaceSwitch) await workspaceSwitch
}

export function switchWorkspace(workspaceId: string): Promise<string | null> {
  const switching = performWorkspaceSwitch(workspaceId)
  workspaceSwitch = switching
  return switching.finally(() => {
    if (workspaceSwitch === switching) workspaceSwitch = undefined
  })
}

async function performWorkspaceSwitch(workspaceId: string): Promise<string | null> {
  if (!clientRuntime.capabilities.localBackend || isCloudApiSession() || !apiBaseUrl()) {
    return 'Workspace switching is unavailable in this session'
  }
  const { seq, controller } = beginAttempt()
  const resume = suspendWorkspaceRequests()
  try {
    const res = await post<BackendCloudStatus>(
      '/v1/cloud/switch',
      { workspace_id: workspaceId },
      controller.signal,
      'session',
    ).finally(resume)
    if (!isCurrent(seq, controller)) return null
    commitBackendStatus(res, 'refresh')
    return null
  } catch (error) {
    if (!isCurrent(seq, controller)) return null
    const message = error instanceof Error ? error.message : 'Could not switch workspace'
    setState({ error: message })
    refreshWorkspaceQueries(state.status === 'connected')
    return message
  }
}

export async function syncCloudAccount(): Promise<string | null> {
  const { seq, controller } = beginAttempt()
  try {
    const res = await post<BackendCloudStatus>('/v1/cloud/sync', undefined, controller.signal, 'session')
    if (!isCurrent(seq, controller)) return null
    commitBackendStatus(res, 'refresh')
    return null
  } catch (error) {
    if (!isCurrent(seq, controller)) return null
    const message = error instanceof Error ? error.message : 'Cloud sync failed'
    if (error instanceof ApiError && error.status === 401) {
      await refreshCloudAccountStatus()
    } else {
      setState({ error: message })
    }
    return message
  }
}

export async function signOutCloudAccount(workspaceId?: string): Promise<void> {
  const { seq, controller } = beginAttempt()
  if (!clientRuntime.capabilities.localBackend || isCloudApiSession() || !apiBaseUrl()) {
    clearWorkspaceQueries()
    setState({ ...EMPTY_STATE, loaded: true })
    return
  }
  try {
    const res = await post<BackendCloudStatus>(
      '/v1/cloud/disconnect',
      workspaceId ? { workspace_id: workspaceId } : undefined,
      controller.signal,
      'session',
    )
    if (!isCurrent(seq, controller)) return
    commitBackendStatus(res, 'sign-out')
  } catch {
    if (!isCurrent(seq, controller)) return
    const remaining = workspaceId ? state.workspaces.filter((ws) => ws.id !== workspaceId) : []
    if (!workspaceId || workspaceId === state.activeWorkspaceId) {
      clearWorkspaceQueries()
      setState({ ...EMPTY_STATE, loaded: true, workspaces: remaining })
    } else {
      setState({ workspaces: remaining })
    }
  }
}
