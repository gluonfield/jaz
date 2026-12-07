import { queryOptions } from '@tanstack/react-query'
import type { SwarmOverview } from '@/lib/api/canonicalThreadTypes'
import { apiEmbeddedGetUrl, get } from '@/lib/api/client'
import { ApiError } from '@/lib/api/response'

export const SWARM_UPDATED = 'swarm_updated'

function swarmPath(threadId: string): string {
  return `/v1/threads/${encodeURIComponent(threadId)}/swarm`
}

export async function fetchSwarm(threadId: string, signal?: AbortSignal, before?: number): Promise<SwarmOverview | null> {
  try {
    return await get<SwarmOverview>(swarmPath(threadId) + (before ? `?before_seq=${before}` : ''), { signal })
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

export function swarmQuery(threadId: string) {
  return queryOptions({
    queryKey: ['thread-swarm', threadId] as const,
    queryFn: ({ signal }) => fetchSwarm(threadId, signal),
  })
}

export function swarmScreenshotUrl(threadId: string, seq: number, index: number): string {
  return apiEmbeddedGetUrl(`${swarmPath(threadId)}/screenshots/${seq}/${index}`)
}
