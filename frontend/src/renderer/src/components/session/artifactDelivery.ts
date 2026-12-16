import type { QueryClient } from '@tanstack/react-query'
import { savedArtifact } from './appTool'
import type { SessionEvent, SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

export function liveArtifacts(threadId: string, client: QueryClient) {
  const calls = (event: SessionEvent) =>
    event.type === 'acp_tool' && event.session_id === threadId && event.acp?.id === threadId
      ? event.acp.tool_calls ?? [] : []

  function previousSaves() {
    const seen = new Set<string>()
    const history = client.getQueryData<SessionMessages>(keys.sessionMessages(threadId))
    const buffered = client.getQueryData<SessionEvent[]>(keys.sessionEvents(threadId))
    for (const events of [history?.events, buffered]) {
      for (const event of events ?? []) {
        for (const call of calls(event)) {
          if (savedArtifact(call)) seen.add(call.id)
        }
      }
    }
    return seen
  }

  let seen: Set<string> | undefined
  return (event: SessionEvent, live: boolean) => {
    const apps = calls(event).flatMap((call) => {
      if (!call.id || call.status !== 'completed') return []
      const app = savedArtifact(call)
      if (!app) return []
      seen ??= previousSaves()
      if (seen.has(call.id)) return []
      seen.add(call.id)
      void client.invalidateQueries({ queryKey: keys.appDetail(app.id) })
      return [app]
    })
    if (apps.length) void client.invalidateQueries({ queryKey: keys.appLists })
    return live ? apps : []
  }
}
