import type { QueryClient } from '@tanstack/react-query'
import { completedAppResults } from '@/lib/appTool'
import type { SessionEvent, SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

export function liveArtifacts(threadId: string, client: QueryClient) {
  const calls = new Set<string>()
  const appIds = new Set<string>()
  let hydrated = false
  return (event: SessionEvent, live: boolean) => {
    const results = completedAppResults(event, threadId)
    if (!results.length) return []
    if (!hydrated) {
      const history = client.getQueryData<SessionMessages>(keys.sessionMessages(threadId))
      const buffered = client.getQueryData<SessionEvent[]>(keys.sessionEvents(threadId))
      for (const events of [history?.events ?? [], buffered ?? []]) {
        for (const prior of events) {
          for (const { id, result } of completedAppResults(prior, threadId)) {
            if ('app' in result) {
              calls.add(id)
              appIds.add(result.app.id)
            }
          }
        }
      }
      hydrated = true
    }

    return results.flatMap(({ id, result }) => {
      if (!('app' in result) || calls.has(id)) return []
      calls.add(id)
      const updating = appIds.has(result.app.id)
      appIds.add(result.app.id)
      void client.invalidateQueries({ queryKey: keys.appDetail(result.app.id) })
      void client.invalidateQueries({ queryKey: keys.appLists })
      return live && !updating ? [result.app] : []
    })
  }
}
