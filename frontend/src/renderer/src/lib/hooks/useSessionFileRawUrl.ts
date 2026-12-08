import { useQuery } from '@tanstack/react-query'
import { sessionFileGrantQuery, sessionFileRawUrl } from '@/lib/api/sessions'

export function useSessionFileRawUrl(sessionId: string, path: string, cloudRunId?: string) {
  const query = sessionFileGrantQuery(sessionId, path, cloudRunId)
  const { data, error, isPending, isStale, refetch } = useQuery(query)
  const renewExpired = () => {
    if (!query.enabled || !data || !isStale) return false
    void refetch({ cancelRefetch: false })
    return true
  }
  return {
    url: query.enabled ? (error ? undefined : data) : path ? sessionFileRawUrl(sessionId, path, cloudRunId) : undefined,
    error: query.enabled ? error : null,
    pending: query.enabled && isPending,
    refetch: query.enabled ? refetch : undefined,
    renewExpired,
  }
}
