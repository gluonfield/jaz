import { useQuery } from '@tanstack/react-query'
import type { FileReference } from '@shared/fileReader'
import { fileTarget, sessionFileGrantQuery, sessionFileRawUrl } from '@/lib/api/sessions'

export function useSessionFileRawUrl(sessionId: string, file: FileReference | string, cloudRunId?: string) {
  const { path } = fileTarget(file)
  const query = sessionFileGrantQuery(sessionId, path, cloudRunId)
  const { data, error, isPending, isStale, refetch } = useQuery(query)
  const renewExpired = () => {
    if (!query.enabled || !data || !isStale) return false
    void refetch({ cancelRefetch: false })
    return true
  }
  return {
    url: query.enabled ? (error ? undefined : data) : path ? sessionFileRawUrl(sessionId, file, cloudRunId) : undefined,
    error: query.enabled ? error : null,
    pending: query.enabled && isPending,
    refetch: query.enabled ? refetch : undefined,
    renewExpired,
  }
}
