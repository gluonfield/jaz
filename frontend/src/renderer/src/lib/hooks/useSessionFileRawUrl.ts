import { useQuery } from '@tanstack/react-query'
import { sessionFileGrantQuery, sessionFileRawUrl } from '@/lib/api/sessions'

export function useSessionFileRawUrl(sessionId: string, path: string, cloudRunId?: string) {
  const query = sessionFileGrantQuery(sessionId, path, cloudRunId)
  const { data, error, refetch } = useQuery(query)
  return {
    url: query.enabled ? data : path ? sessionFileRawUrl(sessionId, path, cloudRunId) : undefined,
    error: query.enabled ? error : null,
    refetch: query.enabled ? refetch : undefined,
  }
}
