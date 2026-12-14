import { queryOptions } from '@tanstack/react-query'
import { get, patch, put } from './client'
import { ApiError } from './response'
import type { MachineFolderGrant } from './serverTypes'

export interface MachineBridgeShareConfig {
  enabled: boolean
  display_name: string
  grants: MachineFolderGrant[]
  allow_exec: boolean
  local_mcps?: string[]
}

export interface MachineBridgeStatus {
  device_id: string
  connected: boolean
  cloud_url?: string
  last_connected_at?: string | null
  last_error?: string
  config: MachineBridgeShareConfig
}

export const machineBridgeQueryKey = ['cloud', 'machine-bridge'] as const

export function isMachineBridgeUnavailable(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 501)
}

function normalizeBridgeStatus(raw: Partial<MachineBridgeStatus> | null | undefined): MachineBridgeStatus {
  const cfg = raw?.config
  return {
    device_id: typeof raw?.device_id === 'string' ? raw.device_id : '',
    connected: Boolean(raw?.connected),
    cloud_url: typeof raw?.cloud_url === 'string' ? raw.cloud_url : '',
    last_connected_at: typeof raw?.last_connected_at === 'string' ? raw.last_connected_at : null,
    last_error: typeof raw?.last_error === 'string' ? raw.last_error : '',
    config: {
      enabled: cfg?.enabled ?? true,
      display_name: typeof cfg?.display_name === 'string' ? cfg.display_name : '',
      grants: Array.isArray(cfg?.grants) ? cfg.grants : [],
      allow_exec: Boolean(cfg?.allow_exec),
      ...(cfg?.local_mcps?.length ? { local_mcps: cfg.local_mcps } : {}),
    },
  }
}

export async function getMachineBridge(signal?: AbortSignal): Promise<MachineBridgeStatus> {
  return normalizeBridgeStatus(await get<MachineBridgeStatus>('/v1/cloud/machine-bridge', { signal }))
}

export async function updateMachineBridge(config: MachineBridgeShareConfig): Promise<MachineBridgeStatus> {
  return normalizeBridgeStatus(await put<MachineBridgeStatus>('/v1/cloud/machine-bridge', config))
}

export type MachinePermission = { directory: string } | { allow_exec: true }

export async function allowMachineAccess(permission: MachinePermission): Promise<MachineBridgeStatus> {
  return normalizeBridgeStatus(await patch<MachineBridgeStatus>('/v1/cloud/machine-bridge', permission))
}

export const machineBridgeQuery = queryOptions({
  queryKey: machineBridgeQueryKey,
  queryFn: ({ signal }) => getMachineBridge(signal),
  refetchInterval: (query) => {
    const status = query.state.data
    return status?.config.enabled && !status.connected && !status.last_error ? 1_200 : 10_000
  },
  retry: false,
})

export function machineFolderQuery(path: string, grants: MachineFolderGrant[]) {
  return queryOptions({
    queryKey: [...machineBridgeQueryKey, path, grants],
    queryFn: ({ signal }) => get<{ path: string; grant_id?: string }>(
      '/v1/cloud/machine-bridge/folder?' + new URLSearchParams({ path }), { signal },
    ),
    retry: false,
  })
}
