import { queryOptions } from '@tanstack/react-query'
import { keys } from '@/lib/query/keys'
import type { PublicShareAppearance } from '@/lib/publicShare'
import { del, put, request } from './client'

// The thread or app a public link shows.
export interface PublicShareTarget {
  kind: 'thread' | 'app'
  id: string
}

export type PublicShareStatus =
  | { active: false }
  | { active: true; url: string; path: string; created_at: string; updated_at: string }

function publicSharePath({ kind, id }: PublicShareTarget): string {
  return `/v1/${kind}s/${encodeURIComponent(id)}/public-share`
}

export function publicShareQuery(target: PublicShareTarget) {
  return queryOptions({
    queryKey: keys.publicShare(target.kind, target.id),
    queryFn: () => request<PublicShareStatus>(publicSharePath(target)),
  })
}

// Creates the link, or replaces what it shows with the thread or app as it is
// now, in the owner's colours.
export function publishPublicShare(target: PublicShareTarget, appearance: PublicShareAppearance): Promise<PublicShareStatus> {
  return put<PublicShareStatus>(publicSharePath(target), { appearance })
}

export function revokePublicShare(target: PublicShareTarget): Promise<void> {
  return del<void>(publicSharePath(target))
}
