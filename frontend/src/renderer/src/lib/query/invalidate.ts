import type { QueryClient, QueryFilters } from '@tanstack/react-query'
import type { Queue } from '@/lib/api/canonicalThreadTypes'
import { keys } from './keys'

export function invalidateSessionLists(
  queryClient: QueryClient,
  opts: { archived?: boolean; session?: string } = {},
) {
  queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
  // Bots are threads too: pins, names, and unread state ride the same writes.
  queryClient.invalidateQueries({ queryKey: keys.bots })
  // Archiving, replying, and renaming all change which threads are unread.
  queryClient.invalidateQueries({ queryKey: keys.feed })
  if (opts.archived) queryClient.invalidateQueries({ queryKey: keys.archivedSessions })
  if (opts.session) {
    queryClient.invalidateQueries({ queryKey: keys.session(opts.session), exact: true })
  }
}

export function refreshSessionQueue(client: QueryClient, sessionId: string, snapshot?: Queue) {
  const queryKey = keys.sessionQueue(sessionId)
  // Supersede earlier reads before applying a mutation or replacing the initial pending request.
  void client.cancelQueries({ queryKey, exact: true }, { silent: true })
  if (snapshot) client.setQueryData(queryKey, snapshot)
  else return client.invalidateQueries({ queryKey })
}

export function invalidateSessionTurnQueries(
  queryClient: QueryClient,
  sessionId: string,
  isCloud: boolean,
  opts: { includeOverview?: boolean; includeLoops?: boolean } = {},
) {
  queryClient.invalidateQueries({ queryKey: keys.usage })
  if (isCloud) {
    queryClient.invalidateQueries({ queryKey: keys.cloudUsageSummary })
    queryClient.invalidateQueries({ queryKey: keys.cloudThreadRepo(sessionId) })
    // The first read may still be in flight when the reply's files commit.
    const previews: QueryFilters = {
      queryKey: keys.sessionFiles(sessionId),
      type: 'active',
      predicate: (query) => query.state.status !== 'success',
    }
    void queryClient.cancelQueries(previews)
    void queryClient.refetchQueries(previews)
    return
  }
  queryClient.invalidateQueries({ queryKey: keys.sessionRepo(sessionId) })
  if (opts.includeOverview) queryClient.invalidateQueries({ queryKey: keys.sessionOverview(sessionId) })
  if (opts.includeLoops) queryClient.invalidateQueries({ queryKey: keys.loops })
}

export function swarmInvalidator(client: QueryClient, threadId: string) {
  const filter = { queryKey: keys.sessionSwarm(threadId) }
  let pending = false
  return async () => {
    const board = client.getQueryCache().find(filter)
    if (!board || pending) return
    if (board.isActive() || board.state.fetchStatus === 'fetching') {
      pending = true
      await new Promise((resolve) => setTimeout(resolve, 50))
      // A pending read can clear an invalidation even after the panel closes.
      await board.promise?.catch(() => {})
      pending = false
    }
    board.invalidate()
    if (board.isActive()) await client.refetchQueries(filter, { cancelRefetch: false })
  }
}
