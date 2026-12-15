import { infiniteQueryOptions } from '@tanstack/react-query'
import { sessionPage } from '@/lib/api/sessions'
import { keys } from '@/lib/query/keys'

export const archivedSessionsQuery = (query: string) => infiniteQueryOptions({
  queryKey: [...keys.archivedSessions, query],
  initialPageParam: '',
  queryFn: ({ pageParam, signal }) => {
    const params = new URLSearchParams({
      archived: 'true',
      limit: '40',
      q: query,
    })
    if (pageParam) params.set('cursor', pageParam)
    return sessionPage(signal, params)
  },
  getNextPageParam: (page) => page.next_cursor || undefined,
})
