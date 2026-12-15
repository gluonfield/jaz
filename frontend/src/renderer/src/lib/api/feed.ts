import { queryOptions } from '@tanstack/react-query'
import { keys } from '../query/keys'
import { get } from './client'
import { updateThreadUserState } from './canonicalThreads'
import type { FeedItem } from './types'

export const feedQuery = queryOptions({
  queryKey: keys.feed,
  queryFn: async () => {
    const data = await get<{ items: FeedItem[] | null }>('/v1/feed')
    return data.items ?? []
  },
  refetchInterval: 15_000,
})

export function markThreadSeen(id: string) {
  return updateThreadUserState(id, { unread: false })
}
