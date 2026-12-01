import type { QueryClient } from '@tanstack/react-query'
import { keys } from '@/lib/query/keys'

const queries = {
  local: [keys.sidebarSessions, keys.mcpApps],
  bots: [keys.bots],
}
const streams = new Set<keyof typeof queries>()

export function hasLiveInvalidations(stream: keyof typeof queries): boolean {
  return streams.has(stream)
}

export function setLiveInvalidations(client: QueryClient, stream: keyof typeof queries, connected: boolean): void {
  if (connected) streams.add(stream)
  else if (!streams.delete(stream)) return
  for (const key of queries[stream]) {
    void client.invalidateQueries({
      queryKey: key,
      predicate: stream === 'bots' ? (query) => query.queryKey.length > 1 : undefined,
    })
  }
}
