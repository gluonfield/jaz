import { mutationOptions, queryOptions } from '@tanstack/react-query'
import { keys } from '@/lib/query/keys'
import { get, request } from './client'
import { cloudWorkspaceHeaders } from './cloudScope'
import { ApiError } from './response'
import type { FolderAccessMode, MachineFolderGrant } from '@/lib/api/serverTypes'

export interface MachineBridgeShareConfig {
  enabled: boolean
  display_name: string
  grants: MachineFolderGrant[]
  allow_exec: boolean
  local_mcps?: string[]
}

export interface MachineBridgeStatus {
  revision?: string
  device_id: string
  connected: boolean
  cloud_url?: string
  last_connected_at?: string | null
  last_error?: string
  missing_folders: string[]
  config: MachineBridgeShareConfig
}

export const machineBridgeQueryKey = ['cloud', 'machine-bridge'] as const

export function isMachineBridgeUnavailable(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 501)
}

function normalizeBridgeStatus(raw: Partial<MachineBridgeStatus> | null | undefined): MachineBridgeStatus {
  const cfg = raw?.config
  return {
    ...(raw?.revision && { revision: raw.revision }),
    device_id: typeof raw?.device_id === 'string' ? raw.device_id : '',
    connected: raw?.connected === true,
    cloud_url: typeof raw?.cloud_url === 'string' ? raw.cloud_url : '',
    last_connected_at: typeof raw?.last_connected_at === 'string' ? raw.last_connected_at : null,
    last_error: typeof raw?.last_error === 'string' ? raw.last_error : '',
    missing_folders: Array.isArray(raw?.missing_folders) ? raw.missing_folders : [],
    config: {
      enabled: cfg?.enabled === true,
      display_name: typeof cfg?.display_name === 'string' ? cfg.display_name : '',
      grants: Array.isArray(cfg?.grants) ? cfg.grants : [],
      allow_exec: cfg?.allow_exec === true,
      ...(cfg?.local_mcps?.length ? { local_mcps: cfg.local_mcps } : {}),
    },
  }
}

const bridgePath = '/v1/cloud/machine-bridge'

export type MachineBridgeScope = { account: string; workspaceID: string }
export type MachinePermission = { directory: string } | { allow_exec: true }

export const machineBridgeQuery = ({ account, workspaceID }: MachineBridgeScope) => queryOptions({
  queryKey: [...machineBridgeQueryKey, account],
  queryFn: async ({ signal }) => normalizeBridgeStatus(await get<MachineBridgeStatus>(bridgePath, {
    signal, headers: cloudWorkspaceHeaders(workspaceID),
  })),
  refetchInterval: ({ state: { data } }) =>
    data?.config.enabled && !data.connected && !data.last_error ? 1_200 : 10_000,
  retry: false,
})

export function machineBridgeMutation(scope: MachineBridgeScope) {
  const { queryKey } = machineBridgeQuery(scope)
  return mutationOptions({
    scope: { id: JSON.stringify(queryKey) },
    mutationFn: async (change: (MachineBridgeShareConfig & { expected_revision?: string }) | MachinePermission, { client }) => {
      const status = normalizeBridgeStatus(await request<MachineBridgeStatus>(bridgePath, {
        method: 'grants' in change ? 'PUT' : 'PATCH',
        headers: { ...cloudWorkspaceHeaders(scope.workspaceID), 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      }))
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, status)
      await Promise.all([
        client.resetQueries({ queryKey: [...queryKey, 'folder'] }),
        client.invalidateQueries({ queryKey: [...keys.cloudMachines, scope.account] }),
      ])
      return status
    },
  })
}

export type MachineFolder =
  | { path: string; grant_id: string; mode: FolderAccessMode }
  | { path: string; grant_id?: never; mode?: never }

export function machineFolderQuery({ account, workspaceID }: MachineBridgeScope, path: string, connectedAt?: string | null) {
  return queryOptions({
    queryKey: [...machineBridgeQueryKey, account, 'folder', path, connectedAt],
    queryFn: ({ signal }) => get<MachineFolder>(
      `${bridgePath}/folder?${new URLSearchParams({ path })}`, { signal, headers: cloudWorkspaceHeaders(workspaceID) },
    ),
    refetchInterval: 10_000,
    retry: false,
  })
}
