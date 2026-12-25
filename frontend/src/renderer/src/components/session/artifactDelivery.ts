import type { QueryClient } from '@tanstack/react-query'
import { completedAppResults } from '@/lib/appTool'
import type { SessionEvent, SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

export function liveArtifacts(threadId: string, client: QueryClient) {
  function previousSaves() {
    const seen = new Set<string>()
    const history = client.getQueryData<SessionMessages>(keys.sessionMessages(threadId))
    const buffered = client.getQueryData<SessionEvent[]>(keys.sessionEvents(threadId))
    for (const events of [history?.events, buffered]) {
      for (const event of events ?? []) {
        for (const { id, result } of completedAppResults(event, threadId)) {
          if ('app' in result) seen.add(id)
        }
      }
    }
    return seen
  }

  let seen: Set<string> | undefined
  return (event: SessionEvent, live: boolean) => {
    const apps = completedAppResults(event, threadId).flatMap(({ id, result }) => {
      if (!('app' in result)) return []
      seen ??= previousSaves()
      if (seen.has(id)) return []
      seen.add(id)
      void client.invalidateQueries({ queryKey: keys.appDetail(result.app.id) })
      return [result.app]
    })
    if (apps.length) void client.invalidateQueries({ queryKey: keys.appLists })
    return live ? apps : []
  }
}
