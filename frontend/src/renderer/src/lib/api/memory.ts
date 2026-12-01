import { queryOptions } from '@tanstack/react-query'
import { get, post, put, request } from './client'
import type { MemoryDreamRunResponse, MemoryHorizon, MemoryIndexReport, MemoryStatus } from './types'
import { keys } from '@/lib/query/keys'
import { ApiError } from '@/lib/api/response'
import { cloudWorkspaceHeaders } from '@/lib/api/cloudScope'
import type { VersionedMarkdown, VersionedMarkdownSource } from '@/lib/versionedMarkdown'

export const memoryQuery = queryOptions({
  queryKey: keys.memory,
  queryFn: () => get<MemoryStatus>('/v1/memory'),
})

export interface MemorySettingsInput {
  enabled?: boolean
  agent?: string
  model?: string
  reasoning_effort?: string
}

export function updateMemorySettings(input: MemorySettingsInput): Promise<MemoryStatus> {
  return put<MemoryStatus>('/v1/memory', input)
}

export function saveMemoryHorizon(name: string, content: string): Promise<MemoryHorizon> {
  return put<MemoryHorizon>(`/v1/memory/horizons/${encodeURIComponent(name)}`, { content })
}

export function reindexMemory(): Promise<MemoryIndexReport> {
  return post<MemoryIndexReport>('/v1/memory/reindex')
}

export function dreamMemory(): Promise<MemoryDreamRunResponse> {
  return post<MemoryDreamRunResponse>('/v1/memory/dream')
}

export function cloudMemorySource(workspace: string, name: string, attachedWorkspace?: string): VersionedMarkdownSource {
  const path = `/v1/memory/pages/${encodeURIComponent(name)}?scope=user`
  const headers = cloudWorkspaceHeaders(attachedWorkspace)
  return {
    queryKey: [...keys.memory, workspace, name],
    load: (signal) => get<VersionedMarkdown>(path, { signal, headers }).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return { body_md: '', version: '' }
      throw error
    }),
    save: (content, expected_version) => request<VersionedMarkdown>(path, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, expected_version }),
    }),
  }
}

export function dreamCloudMemory(attachedWorkspace?: string) {
  return request<{ status?: string }>('/v1/memory/dream-runs', {
    method: 'POST',
    headers: { ...cloudWorkspaceHeaders(attachedWorkspace), 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'user' }),
  })
}
