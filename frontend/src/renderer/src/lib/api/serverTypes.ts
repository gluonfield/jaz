import type { Capabilities, Discovery } from '@/lib/api/canonicalThreadTypes'

export type ServerMode = Discovery['mode']
export type ServerAuthMethod = 'oidc' | 'bearer' | 'none'

export interface ServerCapabilities extends Capabilities {
  session_file_read?: boolean
  cloud_instructions?: boolean
  connected_machines?: boolean
  native_codex_exec_remote?: boolean
  spaces?: boolean
  cloud_environments?: boolean
  thread_plugin_views?: boolean
  swarm?: boolean
  // Threads and published apps take a revocable public read-only link.
  public_shares?: boolean
  // Turns take a reply context, keep it on the message and show it to the agent.
  message_replies?: boolean
  // Messages take emoji reactions and carry them in history.
  message_reactions?: boolean
}

export interface OrgIcon {
  kind: 'none' | 'preset' | 'image'
  preset?: string
  url?: string
}

export interface CloudUser {
  id: string
  org_id: string
  org_name?: string
  email: string
  display_name: string
  role: string
}

export type FolderAccessMode = 'ro' | 'rw' | 'rwd'

export interface MachineFolderGrant {
  id: string
  root_path: string
  mode: FolderAccessMode
  label?: string
}

export interface MachineCapabilities {
  file_staging?: boolean
  local_exec?: boolean
  local_browser?: boolean
  computer_use?: boolean
  local_mcps?: string[]
  max_stage_bytes?: number
}

export interface ConnectedMachine {
  device_id: string
  user_id?: string
  display_name: string
  platform: string
  online: boolean
  capabilities: MachineCapabilities
  folder_grants: MachineFolderGrant[]
  last_seen_at: string
}
