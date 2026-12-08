import { queryOptions } from '@tanstack/react-query'
import type { SwarmOverview } from '@/lib/api/canonicalThreadTypes'
import { apiFetch, get } from '@/lib/api/client'
import { ApiError } from '@/lib/api/response'
import { keys } from '@/lib/query/keys'

export const SWARM_UPDATED = 'swarm_updated'

function swarmPath(threadId: string): string {
  return `/v1/threads/${encodeURIComponent(threadId)}/swarm`
}

export async function fetchSwarm(threadId: string, signal?: AbortSignal, before?: number): Promise<SwarmOverview | null> {
  try {
    return await get<SwarmOverview>(swarmPath(threadId) + (before ? `?before_seq=${before}` : ''), { signal })
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null
    throw error
  }
}

export function swarmQuery(threadId: string) {
  return queryOptions({
    queryKey: keys.sessionSwarm(threadId),
    queryFn: ({ signal }) => fetchSwarm(threadId, signal),
  })
}

const screenshotTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export async function fetchSwarmScreenshot(threadId: string, seq: number, index: number, signal: AbortSignal): Promise<Blob> {
  const response = await apiFetch(`${swarmPath(threadId)}/screenshots/${seq}/${index}`, { signal, cache: 'no-store' })
  const type = response.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (!response.ok || !type || !screenshotTypes.has(type)) {
    throw new Error('Swarm screenshot unavailable')
  }
  return response.blob()
}
