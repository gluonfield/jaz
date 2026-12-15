import { queryOptions } from '@tanstack/react-query'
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
    device_id: typeof raw?.device_id === 'string' ? raw.device_id : '',
    connected: Boolean(raw?.connected),
    cloud_url: typeof raw?.cloud_url === 'string' ? raw.cloud_url : '',
    last_connected_at: typeof raw?.last_connected_at === 'string' ? raw.last_connected_at : null,
    last_error: typeof raw?.last_error === 'string' ? raw.last_error : '',
    missing_folders: Array.isArray(raw?.missing_folders) ? raw.missing_folders : [],
    config: {
      enabled: cfg?.enabled === true,
      display_name: typeof cfg?.display_name === 'string' ? cfg.display_name : '',
      grants: Array.isArray(cfg?.grants) ? cfg.grants : [],
      allow_exec: Boolean(cfg?.allow_exec),
      ...(cfg?.local_mcps?.length ? { local_mcps: cfg.local_mcps } : {}),
    },
  }
}

const bridgePath = '/v1/cloud/machine-bridge'

export type MachineBridgeScope = { account: string; workspaceID: string }
export type MachinePermission = { directory: string } | { allow_exec: true }

export async function updateMachineBridge(
  workspaceID: string,
  ...[method, body]: ['PUT', MachineBridgeShareConfig] | ['PATCH', MachinePermission]
): Promise<MachineBridgeStatus> {
  const status = await request<MachineBridgeStatus>(bridgePath, {
    method,
    headers: { ...cloudWorkspaceHeaders(workspaceID), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return normalizeBridgeStatus(status)
}

export const machineBridgeQuery = ({ account, workspaceID }: MachineBridgeScope) => queryOptions({
  queryKey: [...machineBridgeQueryKey, account],
  queryFn: async ({ signal }) => normalizeBridgeStatus(await get<MachineBridgeStatus>(bridgePath, {
    signal, headers: cloudWorkspaceHeaders(workspaceID),
  })),
  refetchInterval: 10_000,
  retry: false,
})

type MachineFolder =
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
