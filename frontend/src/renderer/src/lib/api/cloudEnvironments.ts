import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { ApiError, get, request } from '@/lib/api/client'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import type { CloudGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import type { CloudThread } from '@/lib/api/cloudThreads'
import { confirmedPublish, DEFAULT_ENVIRONMENT_ID } from '@/lib/cloudEnvironments'
import { keys } from '@/lib/query/keys'

export const ENVIRONMENT_SETUP_SOURCE = 'cloud_environment_setup'

export type EnvironmentVisibility = 'only_me' | 'space' | 'org'
export type EgressCeiling = 'no_internet' | 'allowlist' | 'full'

export interface EnvironmentEgress {
  all: boolean
  package_manager_domains: boolean
  additional_allowed_domains: string[]
}

// The credential itself is write-only: it goes to the secrets endpoint under
// this ID and is never read back. has_value is set by the server.
export interface EnvironmentHTTPSecret {
  id: string
  name: string
  host: string
  header: string
  has_value?: boolean
}

export interface EnvironmentUserSecret {
  id: string
  name?: string
  description?: string
  host: string
  header: string
  header_prefix?: string
  path_prefix?: string
  methods?: string[]
  configured?: boolean
  vault_item_id?: string
}

export interface EnvironmentVariable {
  name: string
  value: string
}

export interface EnvironmentDraft {
  name: string
  description: string
  repos: CloudGitRepoSpec[]
  install_script: string
  start_skill: string
  egress: EnvironmentEgress
  http_secrets: EnvironmentHTTPSecret[]
  env_vars: EnvironmentVariable[]
  visibility: EnvironmentVisibility
  space_id?: string
  required_user_secrets?: EnvironmentUserSecret[]
  oidc_connection_ids: string[]
}

export interface EnvironmentPublish {
  version: number
  // The draft revision this attempt froze.
  revision: number
  status: 'preparing' | 'published' | 'failed'
  stage?: 'queued' | 'preparing'
  error?: string
  snapshot_status?: 'queued' | 'preparing' | 'ready' | 'failed'
  snapshot_error?: string
}

export interface EnvironmentTest {
  revision: number
  status: 'running' | 'passed' | 'failed'
  // The draft's install inputs changed after this result.
  stale?: boolean
  log?: string
  blocked_domains?: string[]
}

// What anyone allowed to use an environment sees. `repos` are the published
// version's; an unpublished environment is listed only to its owner.
export interface CloudEnvironment {
  id: string
  name: string
  description?: string
  visibility: EnvironmentVisibility
  space_id?: string
  required_user_secrets?: EnvironmentUserSecret[]
  owner_user_id: string
  owner_name?: string
  can_edit: boolean
  published_version?: number
  repos: CloudGitRepoSpec[]
  allows_repo_selection?: boolean
  missing_user_secrets?: string[]
  publish?: EnvironmentPublish
  disabled?: boolean
  updated_at: string
}

export interface EnvironmentOIDCConnection {
  id: string
  name: string
  audience: string
}

// The owner's view: the mutable draft and everything the editor shows.
export interface CloudEnvironmentDetail extends CloudEnvironment {
  revision: number
  draft?: EnvironmentDraft
  test?: EnvironmentTest
  egress_ceiling: EgressCeiling
  package_manager_domains: string[]
  oidc_connections: EnvironmentOIDCConnection[]
  tailscale_key_set: boolean
  setup_thread_id?: string
}

const root = '/v1/environments'
const path = (id: string, suffix = '') => `${root}/${encodeURIComponent(id)}${suffix}`

// Every write names the workspace the editor was showing, so a Desktop whose
// active workspace changed underneath rejects it instead of applying it elsewhere.
function write<T>(workspaceID: string, method: string, url: string, body?: unknown): Promise<T> {
  return request<T>(url, {
    method,
    headers: { ...cloudWorkspaceHeaders(workspaceID), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

// The server lists the built-in Default environment too; the UI offers it itself.
export async function listEnvironments(signal?: AbortSignal): Promise<CloudEnvironment[]> {
  const { environments } = await get<{ environments: CloudEnvironment[] | null }>(root, { signal })
  return (environments ?? []).filter((environment) => environment.id !== DEFAULT_ENVIRONMENT_ID)
}

export const environmentsQuery = queryOptions({
  queryKey: keys.cloudEnvironments,
  queryFn: ({ signal }) => listEnvironments(signal),
  staleTime: 15_000,
})

export function syncPublishedEnvironment(client: QueryClient, detail: CloudEnvironmentDetail) {
  const publish = confirmedPublish(detail)
  if (!publish) return
  const { queryKey } = environmentsQuery
  const catalog = client.getQueryData(queryKey) ?? []
  const current = catalog.find((entry) => entry.id === detail.id)
  if (current?.published_version !== undefined && current.published_version >= publish.version) return

  const {
    id, name, description, visibility, space_id, owner_user_id, owner_name, can_edit, disabled, repos,
    allows_repo_selection, required_user_secrets, missing_user_secrets, updated_at,
  } = detail
  const published: CloudEnvironment = {
    id, name, description, visibility, space_id, owner_user_id, owner_name, can_edit, disabled, repos,
    allows_repo_selection, required_user_secrets, missing_user_secrets, updated_at,
    published_version: publish.version, publish,
  }
  // Hold off older list reads so New Chat can use the confirmed publication immediately.
  void client.cancelQueries({ queryKey, exact: true })
  client.setQueryData(queryKey, current ? catalog.map((entry) => entry.id === detail.id ? published : entry) : [...catalog, published])
  void client.fetchQuery({ ...environmentsQuery, staleTime: 0 }).catch(() => {})
}

export const environmentQuery = (id: string) =>
  queryOptions({
    queryKey: keys.cloudEnvironment(id),
    queryFn: ({ signal }) => get<CloudEnvironmentDetail>(path(id), { signal }),
  })

export function createEnvironment(workspaceID: string) {
  return write<CloudEnvironmentDetail>(workspaceID, 'POST', root, {})
}

// Rejected with 409 when `revision` is no longer the draft's current one.
export function saveEnvironmentDraft(workspaceID: string, id: string, revision: number, draft: EnvironmentDraft) {
  return write<CloudEnvironmentDetail>(workspaceID, 'PUT', path(id, '/draft'), { revision, draft })
}

export function testEnvironment(workspaceID: string, id: string, revision: number) {
  return write<CloudEnvironmentDetail>(workspaceID, 'POST', path(id, '/test'), { revision })
}

export function publishEnvironment(workspaceID: string, id: string, revision: number) {
  return write<CloudEnvironmentDetail>(workspaceID, 'POST', path(id, '/publish'), { revision })
}

export function archiveEnvironment(workspaceID: string, id: string) {
  return write<void>(workspaceID, 'DELETE', path(id))
}

export function setEnvironmentSecret(workspaceID: string, id: string, secretId: string, value: string) {
  return write<void>(workspaceID, 'PUT', path(id, `/secrets/${encodeURIComponent(secretId)}`), { value })
}

export function revokeEnvironmentSecret(workspaceID: string, id: string, secretId: string) {
  return write<void>(workspaceID, 'DELETE', path(id, `/secrets/${encodeURIComponent(secretId)}`))
}

export function setEnvironmentTailscaleKey(workspaceID: string, id: string, authKey: string) {
  return write<void>(workspaceID, 'PUT', path(id, '/tailscale'), { auth_key: authKey })
}

export function removeEnvironmentTailscaleKey(workspaceID: string, id: string) {
  return write<void>(workspaceID, 'DELETE', path(id, '/tailscale'))
}

export interface EnvironmentSetupModel {
  model_profile_id?: string
  model?: string
  reasoning_effort?: string
}

// Returns the environment's one private setup thread. The server creates it on
// first use and starts the setup agent's opening turn with `model`.
export function openEnvironmentSetup(workspaceID: string, id: string, model: EnvironmentSetupModel) {
  return write<CloudThread>(workspaceID, 'POST', path(id, '/setup-session'), model)
}


export function setEnvironmentUserSecret(workspaceID: string, id: string, slot: string, value: string) {
  return write<unknown>(workspaceID, 'PUT', path(id, `/user-secrets/${encodeURIComponent(slot)}`), { value })
}

export function deleteEnvironmentUserSecret(workspaceID: string, id: string, slot: string) {
  return write<void>(workspaceID, 'DELETE', path(id, `/user-secrets/${encodeURIComponent(slot)}`))
}

export function missingEnvironmentSecrets(error: unknown): { id: string; slots: EnvironmentUserSecret[] } | undefined {
  if (!(error instanceof ApiError) || error.status !== 428) return
  const body = error.body as { code?: string; environment_id?: string; missing_user_secrets?: EnvironmentUserSecret[] } | undefined
  if (body?.code === 'missing_user_secrets' && body.environment_id && body.missing_user_secrets?.length) {
    return { id: body.environment_id, slots: body.missing_user_secrets }
  }
}
