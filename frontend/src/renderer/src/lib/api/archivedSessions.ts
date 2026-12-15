import { infiniteQueryOptions } from '@tanstack/react-query'
import { threadPath } from './canonicalThreads'
import { get, isCloudApiSession } from '@/lib/api/client'
import { listRegularSessions } from '@/lib/api/sessions'
import type { Session } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

export const archivedSessionsQuery = (query: string) => infiniteQueryOptions({
  queryKey: [...keys.archivedSessions, query],
  initialPageParam: '',
  queryFn: async ({ pageParam, signal }) => {
    if (isCloudApiSession()) {
      const needle = query.trim().toLowerCase()
      const sessions = (await listRegularSessions(signal))
        .filter((s) => s.archived && (!needle || (s.title ?? s.slug ?? s.id).toLowerCase().includes(needle)))
      return { sessions }
    }
    const params = new URLSearchParams({
      archived: 'true',
      limit: '40',
      q: query,
    })
    if (pageParam) params.set('cursor', pageParam)
    const { threads, next_cursor } = await get<{ threads: Session[]; next_cursor?: string }>(`${threadPath()}?${params}`, { signal })
    return { sessions: threads, next_cursor }
  },
  getNextPageParam: (page) => page.next_cursor || undefined,
})
