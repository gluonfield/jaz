import { replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { getSessionMessagesPage } from '@/lib/api/sessions'
import { ApiError } from '@/lib/api/client'
import type { SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { historyOverlaps, historyReplayCursor, isLocalBotHistory, isPagedCloudHistory, loadEarlierHistoryPages, mergeEarlierHistory, mergeLatestHistory } from '@/lib/sessionHistory'

function fetchEarlierHistoryPages(
  sessionId: string,
  current: SessionMessages,
  signal: AbortSignal,
  { turns = 24, throughSeq }: { turns?: number; throughSeq?: number } = {},
): Promise<SessionMessages[]> {
  return loadEarlierHistoryPages(current, (cursor) =>
    getSessionMessagesPage(sessionId, {
      beforeSeq: cursor.oldest_seq,
      beforeMessageSeq: cursor.before_message_seq,
      beforeEventSeq: cursor.before_event_seq,
      historyRevision: cursor.history_revision,
      turns,
    }, signal), throughSeq,
  )
}

// Earlier history the server still holds, fetched a page at a time.
export interface HistoryPaging {
  hasEarlier: boolean
  loading: boolean
  cursor?: number
  loadEarlier: () => Promise<boolean>
}

const fetchedLatest = new WeakSet<SessionMessages>()

export function useSessionHistory(sessionId: string, onLoadError: (message: string) => void) {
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
      (error instanceof ApiError && error.status === 409) || failureCount < 1,
    queryFn: async ({ signal }) => {
      const latest = await getSessionMessagesPage(sessionId, {}, signal)
      let result: SessionMessages
      const localBot = isLocalBotHistory(latest)
      if (localBot || isPagedCloudHistory(latest)) {
        const current = queryClient.getQueryData<SessionMessages>(keys.sessionMessages(sessionId))
        if (current && (localBot || current.history_revision === latest.history_revision) && !historyOverlaps(current, latest)) {
          const gap = await fetchEarlierHistoryPages(sessionId, latest, signal, { throughSeq: historyReplayCursor(current) })
          result = mergeEarlierHistory(latest, ...gap)
        } else {
          result = latest
        }
      } else {
        result = latest.oldest_seq !== undefined || latest.session.source_type === 'bot'
          ? latest
          : mergeEarlierHistory(latest, ...await fetchEarlierHistoryPages(sessionId, latest, signal))
      }
      fetchedLatest.add(result)
      return result
    },
  })
  const { refetch } = query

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
          const pages = await fetchEarlierHistoryPages(sessionId, current, controller.signal, { turns })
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
  const paging = useMemo<HistoryPaging>(
    () => ({ hasEarlier, loading: loadingEarlierHistory, cursor, loadEarlier: () => loadEarlierHistory() }),
    [hasEarlier, loadingEarlierHistory, cursor, loadEarlierHistory],
  )
  return { ...query, paging }
}
