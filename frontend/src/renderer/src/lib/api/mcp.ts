import { hasLiveInvalidations } from '@/lib/query/liveInvalidations'
import { queryOptions } from '@tanstack/react-query'
import { keys } from '../query/keys'
import { del, get, post, put } from './client'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { MCPEntrypoint, MCPServer, MCPServerInput, MCPServerStatus } from './types'

function normalizeServer(server: MCPServer): MCPServer {
  return {
    ...server,
    headers: server.headers ?? [],
    oauth: server.oauth ?? {},
  }
}

function normalizeInput(input: MCPServerInput): MCPServerInput {
  return {
    ...input,
    name: input.name.trim(),
    url: input.url.trim(),
    command: input.command?.trim(),
    bearer_token_env_var: input.bearer_token_env_var?.trim() || undefined,
    bearer_token: input.bearer_token?.trim(),
    oauth: normalizeOAuth(input.oauth),
    headers: (input.headers ?? [])
      .map((header) => normalizedHeader(header))
      .filter((header) => header.name !== ''),
  }
}

function normalizedHeader(header: NonNullable<MCPServerInput['headers']>[number]) {
  const name = header.name.trim()
  const envvar = header.envvar?.trim()
  if (envvar) return { name, envvar }
  return { name, value: header.value }
}

function normalizeOAuth(oauth: MCPServerInput['oauth']): MCPServerInput['oauth'] | undefined {
  if (!oauth) return undefined
  const out = {
    client_id: oauth.client_id?.trim() || undefined,
    client_secret_env_var: oauth.client_secret_env_var?.trim() || undefined,
    issuer: oauth.issuer?.trim() || undefined,
  }
  return out.client_id || out.client_secret_env_var || out.issuer ? out : undefined
}

export const mcpServersQuery = queryOptions({
  queryKey: keys.mcpServers,
  queryFn: async () => {
    const data = await get<{ servers: MCPServer[] | null; oauth_redirect_url: string }>('/v1/mcp/servers')
    return { ...data, servers: (data.servers ?? []).map(normalizeServer) }
  },
})

export function createMCPServer(input: MCPServerInput): Promise<MCPServer> {
  return post<MCPServer>('/v1/mcp/servers', normalizeInput(input)).then(normalizeServer)
}

export function updateMCPServer(id: string, input: MCPServerInput): Promise<MCPServer> {
  return put<MCPServer>(`/v1/mcp/servers/${id}`, normalizeInput(input)).then(normalizeServer)
}

export function deleteMCPServer(id: string): Promise<{ ok: boolean }> {
  return del<{ ok: boolean }>(`/v1/mcp/servers/${id}`)
}

export function setMCPServerEnabled(id: string, enabled: boolean): Promise<MCPServer> {
  return post<MCPServer>(`/v1/mcp/servers/${id}/${enabled ? 'enable' : 'disable'}`).then(
    normalizeServer,
  )
}

export function testMCPServer(id: string): Promise<MCPServerStatus> {
  return post<MCPServerStatus>(`/v1/mcp/servers/${id}/test`)
}

export function authorizeMCPServer(id: string): Promise<MCPServerStatus> {
  return post<MCPServerStatus>(`/v1/mcp/servers/${id}/authorize`)
}

export const mcpEntrypointsQuery = queryOptions({
  queryKey: keys.mcpApps,
  queryFn: async () => (await get<{ entrypoints: MCPEntrypoint[] }>('/v1/mcp/apps')).entrypoints,
  refetchInterval: () => hasLiveInvalidations('local') ? false : 5000,
})

export type MCPAppResource = { html: string; sandbox_domain?: string }

// Opening an entrypoint picks up app changes; unchanged HTML keeps the
// running app as it is. An app is megabytes read from its server, so views
// opened within a minute share one read.
export function mcpAppQuery(serverId: string, tool: string) {
  return queryOptions({
    queryKey: keys.mcpApp(serverId, tool),
    queryFn: ({ signal }) => get<MCPAppResource>(
      `/v1/mcp/apps/${encodeURIComponent(serverId)}/resource?tool=${encodeURIComponent(tool)}`,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
    ),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })
}

export function callMCPAppTool(
  serverId: string,
  params: { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> },
): Promise<CallToolResult> {
  return post<CallToolResult>(`/v1/mcp/apps/${serverId}/tools/call`, params)
}

// deepLinkTarget reads OpenAI's MCP extensions deep link to a global
// entrypoint: {scheme}://plugins/{pluginId}/app/{toolName}?path=….
export function deepLinkTarget(url: string): { tool: string; path: string } | undefined {
  const match = /^(?:codex|chatgpt):\/\/plugins\/[^/?#]+\/app\/([^/?#]+)(?:\?([^#]*))?$/.exec(url)
  if (!match) return undefined
  const path = new URLSearchParams(match[2] ?? '').get('path') ?? '/'
  return path.startsWith('/') ? { tool: decodeURIComponent(match[1]), path } : undefined
}

// entrypointKey names an entrypoint in routes and panel tab ids.
export function entrypointKey(entry: Pick<MCPEntrypoint, 'server_id' | 'tool'>): string {
  return `${encodeURIComponent(entry.server_id)}/${encodeURIComponent(entry.tool)}`
}

// fileEntrypoint is the viewer a connected server offers for a file path.
export function fileEntrypoint(entrypoints: MCPEntrypoint[], path: string): MCPEntrypoint | undefined {
  const name = path.toLowerCase()
  return entrypoints.find((entry) => entry.type === 'file' && entry.extensions?.some((ext) => name.endsWith(ext)))
}
