import { replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { threadHistoryTransport } from '@/lib/api/canonicalThreads'
import { getSessionMessagesPage } from '@/lib/api/sessions'
import { ApiError } from '@/lib/api/client'
import type { SessionMessages } from '@/lib/api/types'
import { mirroredHistory, refreshCloudHistory } from '@/lib/query/cloudHistory'
import { keys } from '@/lib/query/keys'
import { completeLatestHistory, historyOverlaps, historyReplayCursor, loadEarlierHistoryPages, mergeEarlierHistory, mergeLatestHistory } from '@/lib/sessionHistory'

function fetchEarlierHistoryPage(
  sessionId: string,
  cursor: SessionMessages,
  signal: AbortSignal,
  turns = 24,
): Promise<SessionMessages> {
  return getSessionMessagesPage(sessionId, {
    beforeSeq: cursor.oldest_seq,
    beforeMessageSeq: cursor.before_message_seq,
    beforeEventSeq: cursor.before_event_seq,
    historyRevision: cursor.history_revision,
    turns,
  }, signal)
}

// Earlier history the server still holds, fetched a page at a time.
export interface HistoryPaging {
  hasEarlier: boolean
  loading: boolean
  cursor?: number
  through?: number
  loadEarlier: () => Promise<boolean>
}

const fetchedLatest = new WeakSet<SessionMessages>()

export function useSessionHistory(sessionId: string, onLoadError: (message: string) => void, cloud?: 'attached' | 'direct') {
  const queryClient = useQueryClient()
  const request = useRef<AbortController | null>(null)
  const [loadingEarlierHistory, setLoadingEarlierHistory] = useState(false)
  const query = useQuery<SessionMessages>({
    queryKey: keys.sessionMessages(sessionId),
    staleTime: queryClient.getDefaultOptions().queries?.staleTime === Infinity ? Infinity : 0,
    structuralSharing: (previous, incoming) => {
      const page = incoming as SessionMessages
      return replaceEqualDeep(
        previous,
        fetchedLatest.has(page) ? mergeLatestHistory(previous as SessionMessages | undefined, page) : page,
      )
    },
    retry: (failureCount, error) =>
      (!cloud && error instanceof ApiError && error.status === 409) || (failureCount < 1 && !historyAccessDenied(error)),
    queryFn: async ({ signal }) => {
      const key = keys.sessionMessages(sessionId)
      const cached = queryClient.getQueryData<SessionMessages>(key)
      const transport = threadHistoryTransport(cloud, cached?.session.backend === 'cloud')
      const result = transport.canonical && await refreshCloudHistory(queryClient, sessionId, transport.preferMirror, signal)
      if (result && !result.snapshot) return result.history
      const latest = result ? result.history : await getSessionMessagesPage(sessionId, {}, signal)
      const current = queryClient.getQueryData<SessionMessages>(key)
      const complete = await completeLatestHistory(current, latest, (cursor) => fetchEarlierHistoryPage(sessionId, cursor, signal))
      fetchedLatest.add(complete)
      return complete
    },
  })
  const { refetch } = query
  const snapshot = query.data

  useEffect(() => {
    if (snapshot && mirroredHistory.has(snapshot)) void refetch()
  }, [snapshot, refetch])

  useEffect(() => {
    request.current?.abort()
    request.current = null
    setLoadingEarlierHistory(false)
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [sessionId])

  const loadEarlierHistory = useCallback(async (turns = 24): Promise<boolean> => {
    let current = queryClient.getQueryData<SessionMessages>(keys.sessionMessages(sessionId))
    if (!current?.has_earlier || request.current) return false
    const controller = new AbortController()
    request.current = controller
    setLoadingEarlierHistory(true)
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const pages = await loadEarlierHistoryPages(current, (cursor) => fetchEarlierHistoryPage(sessionId, cursor, controller.signal, turns))
          const cached = queryClient.getQueryData<SessionMessages>(keys.sessionMessages(sessionId))
          if (!cached || cached.history_revision !== current.history_revision || !historyOverlaps(current, cached)) {
            if (cached?.has_earlier && attempt === 0) {
              current = cached
              continue
            }
            if (cached?.has_earlier) onLoadError('Session history changed again while loading')
            return false
          }
          queryClient.setQueryData(keys.sessionMessages(sessionId), mergeEarlierHistory(cached, ...pages))
          return true
        } catch (error) {
          if (controller.signal.aborted) return false
          if (error instanceof ApiError && error.status === 409 && attempt === 0) {
            const refreshed = await refetch()
            if (refreshed.error) {
              onLoadError(refreshed.error.message)
              return false
            }
            if (!refreshed.data?.has_earlier) return false
            current = refreshed.data
            continue
          }
          onLoadError((error as Error).message)
          return false
        }
      }
      return false
    } finally {
      if (request.current === controller) {
        request.current = null
        setLoadingEarlierHistory(false)
      }
    }
  }, [onLoadError, queryClient, refetch, sessionId])

  const loadInitialHistory = useEffectEvent(() => loadEarlierHistory(14))
  useEffect(() => {
    const target = query.data?.history_target_event_seq
    if (target && (query.data?.before_event_seq ?? 0) > target) void loadInitialHistory()
  }, [query.data])

  const hasEarlier = query.data?.has_earlier ?? false
  const cursor = query.data?.oldest_seq ?? query.data?.before_event_seq ?? query.data?.before_message_seq
  const through = historyReplayCursor(query.data)
  const paging = useMemo<HistoryPaging>(
    () => ({ hasEarlier, loading: loadingEarlierHistory, cursor, through, loadEarlier: () => loadEarlierHistory() }),
    [hasEarlier, loadingEarlierHistory, cursor, through, loadEarlierHistory],
  )
  return { ...query, paging }
}

export function historyAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status)
}
