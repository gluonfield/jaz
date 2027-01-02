import { mutationOptions, queryOptions } from '@tanstack/react-query'
import { acpStatusPending } from '@/lib/agentRuntimes'
import { inputFromSettings, normalizeAgentSettings } from '@/lib/agentSettings'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import { keys } from '@/lib/query/keys'
import { get, post, put } from '@/lib/api/client'
import type {
  ACPAgentAuth,
  ACPAuthLogin,
  ACPDisconnectResult,
  ACPGoogleCloudLogin,
  AgentSettings,
  BrowserStatus,
} from './types'

export type Verbosity = 'concise' | 'balanced' | 'detailed'
type ResponseSettings = { response_verbosity: Verbosity }

export function responseSettings(account: string, workspaceID: string) {
  const path = '/v1/settings/response'
  const queryKey = keys.responseSettings(account)
  const headers = cloudWorkspaceHeaders(workspaceID)
  return {
    query: queryOptions({
      queryKey,
      queryFn: ({ signal }) => get<ResponseSettings>(path, { signal, headers }),
    }),
    save: mutationOptions({
      scope: { id: JSON.stringify(queryKey) },
      mutationFn: async (verbosity: Verbosity, { client }) => {
        const saved = await put<ResponseSettings>(path, { response_verbosity: verbosity }, headers)
        await client.cancelQueries({ queryKey })
        client.setQueryData(queryKey, saved)
      },
    }),
  }
}

export const agentSettingsQuery = queryOptions({
  queryKey: keys.agentSettings,
  queryFn: async ({ signal }) => normalizeAgentSettings(await get<AgentSettings>('/v1/settings/agents', { signal })),
  refetchInterval: ({ state: { data } }) => Object.values(data?.acp_auth ?? {}).some(acpStatusPending) ? 500 : false,
})

type StorageInventory = {
  free_bytes: number
  floor_bytes: number
  items: { kind: string; path: string; bytes: number; reason?: string; token?: string }[]
}

const storageEndpoint = '/v1/local/storage'

export const storageQuery = queryOptions({
  queryKey: keys.localStorage,
  queryFn: ({ signal }) => get<StorageInventory>(storageEndpoint, { signal, scope: 'session' }),
  refetchOnWindowFocus: false,
  retry: false,
  gcTime: 0,
})

export function reclaimStorage(token: string) {
  return post(storageEndpoint, { token }, undefined, 'session')
}

export const computerSettingsQuery = queryOptions({
  queryKey: keys.computerSettings,
  queryFn: () => get<{ enabled: boolean }>('/v1/computer'),
})

export function updateComputerSettings(enabled: boolean): Promise<{ enabled: boolean }> {
  return put('/v1/computer', { enabled })
}

export const browserSettingsQuery = queryOptions({
  queryKey: keys.browserSettings,
  queryFn: () => get<BrowserStatus>('/v1/browser'),
  refetchInterval: 2000,
})

// providerKeys maps a model provider id (e.g. "openrouter") to a freshly
// pasted API key; the backend stores it as that provider's key env var.
export function updateAgentSettings(
  settings: AgentSettings,
  providerKeys?: Record<string, string>,
): Promise<AgentSettings> {
  return put<AgentSettings>('/v1/settings/agents', inputFromSettings(settings, providerKeys)).then(
    normalizeAgentSettings,
  )
}

export function updateBrowserSettings(enabled: boolean): Promise<BrowserStatus> {
  return put<BrowserStatus>('/v1/browser', { enabled })
}

export function startACPAuthLogin(
  agent: string,
  auth?: ACPAgentAuth,
  googleCloud?: ACPGoogleCloudLogin,
): Promise<ACPAuthLogin> {
  return post<ACPAuthLogin>(`/v1/acp/agents/${encodeURIComponent(agent)}/auth/login`, {
    auth,
    google_cloud: googleCloud,
  })
}

export function prepareACPAgent(agent: string): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>(`/v1/acp/agents/${encodeURIComponent(agent)}/prepare`)
}

export function getACPAuthLogin(id: string): Promise<ACPAuthLogin> {
  return get<ACPAuthLogin>(`/v1/acp/auth-logins/${encodeURIComponent(id)}`)
}

// Hands a code the browser printed back to a login process that's blocked
// waiting for it — the remote/headless flow, where the CLI can't capture an
// OAuth redirect on the user's machine.
export function submitACPAuthLoginInput(id: string, input: string): Promise<ACPAuthLogin> {
  return post<ACPAuthLogin>(`/v1/acp/auth-logins/${encodeURIComponent(id)}/input`, { input })
}

export function disconnectACPAuth(agent: string): Promise<ACPDisconnectResult> {
  return post(`/v1/acp/agents/${encodeURIComponent(agent)}/auth/disconnect`)
}
