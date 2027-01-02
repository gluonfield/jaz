import { notifyManager, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent, useState } from 'react'
import { workerQuestionsQuery } from '@/lib/api/bots'
import { isCloudApiSession } from '@/lib/api/client'
import { threadState } from '@/lib/api/canonicalThreadTypes'
import { SWARM_UPDATED } from '@/lib/api/swarm'
import { openSessionEvents } from '@/lib/api/sse'
import type { SessionEvent, SessionMessages } from '@/lib/api/types'
import { invalidateSessionTurnQueries, refreshSessionQueue, swarmInvalidator } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import { applyMessageReactions } from '@/lib/reactions'
import { isSessionRefreshEventType, mergeSessionEvent } from '@/lib/sessionEvents'
import { reconcileLiveHistory } from '@/lib/sessionHistory'

// Subscribes to a session's SSE stream while mounted; events accumulate in
// the query cache. Cache writes are batched and sidebar invalidations
// debounced so a busy turn costs one render per flush, not one per event.
// `live` says the thread on screen has caught up, so what comes next is new:
// what a connection replays first was there already.
export function useSessionEvents(
  sessionId: string,
  history: SessionMessages | undefined,
  onEvent?: (event: SessionEvent, live: boolean) => void,
) {
  const queryClient = useQueryClient()
  const [swarmAvailable, setSwarmAvailable] = useState<boolean | 'legacy'>(false)
  const [live, setLive] = useState(false)
  const afterSeq = history?.replay_cursor
  const bot = history?.session.source_type === 'bot'
  const workerOwner = history?.session.source_type === 'bot_worker' ? history.session.source_id : undefined
  const { data: workerQuestions } = useQuery(workerQuestionsQuery(workerOwner, sessionId))
  const cloud = history?.session.backend === 'cloud' || isCloudApiSession()
  const historyRevision = history?.history_revision
  const ready = afterSeq !== undefined
  const hydratedEvents = history?.events
  const readCursor = useEffectEvent(() => afterSeq ?? 0)
  const notify = useEffectEvent((event: SessionEvent, live: boolean) => onEvent?.(event, live))

  const pruneHydrated = useEffectEvent(() => {
    if (!history) return
    queryClient.setQueryData<SessionEvent[]>(keys.sessionEvents(sessionId), (prev) => prev && reconcileLiveHistory(prev, history))
  })
  useEffect(() => pruneHydrated(), [sessionId, afterSeq, hydratedEvents])

  useEffect(() => {
    if (!ready) return
    let connectedOnce = false
    let generation = 0
    let stopped = false
    const historyKey = keys.sessionMessages(sessionId)
    const cachedHistory = () => queryClient.getQueryData<SessionMessages>(historyKey)
    const refreshSwarm = swarmInvalidator(queryClient, sessionId)
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    let refreshThrough = 0
    let refreshing: Promise<void> | undefined
    const refreshCloudHistory = async () => {
      const through = refreshThrough
      refreshThrough = 0
      const inFlight = queryClient.isFetching({ queryKey: historyKey }) > 0
      await queryClient.invalidateQueries({ queryKey: historyKey }, { cancelRefetch: false })
      if (!stopped && inFlight && (cachedHistory()?.replay_cursor ?? 0) < through) {
        await queryClient.invalidateQueries({ queryKey: historyKey }, { cancelRefetch: false })
      }
    }
    const flushHistory = () => {
      clearTimeout(refreshTimer)
      refreshTimer = undefined
      refreshing = cloud ? refreshCloudHistory() : queryClient.invalidateQueries({ queryKey: historyKey })
    }
    const refreshHistory = (seq = 0) => {
      if (!cloud) return flushHistory()
      refreshThrough = Math.max(refreshThrough, seq)
      refreshTimer ??= setTimeout(flushHistory, 50)
    }
    let queueChanged = false
    const refetchMessages = (seq?: number) => {
      queueChanged = true
      refreshHistory(seq)
      invalidateSessionTurnQueries(queryClient, sessionId, cloud, { includeOverview: true, includeLoops: true })
    }
    let pending: SessionEvent[] = []
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    let listsTimer: ReturnType<typeof setTimeout> | null = null
    let overviewChanged = false
    let acpRunning = false
    const flush = () => {
      flushTimer = null
      if (queueChanged) {
        queueChanged = false
        void refreshSessionQueue(queryClient, sessionId)
      }
      if (!pending.length) return
      const batch = pending
      pending = []
      const saved = cachedHistory()
      queryClient.setQueryData<SessionEvent[]>(keys.sessionEvents(sessionId), (prev = []) => {
        const merged = batch.reduce((events, event) => {
          // A delta can hydrate part of a thought batch while later chunks are still live.
          if (event.projection_op === 'append') {
            return event.seq && events.some((item) => item.seq === event.seq) ? events : [...events, event]
          }
          return mergeSessionEvent(events, event)
        }, prev)
        return reconcileLiveHistory(merged, saved)
      })
    }
    const invalidateLists = () => {
      listsTimer = null
      queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
      if (overviewChanged) {
        overviewChanged = false
        queryClient.invalidateQueries({ queryKey: keys.sessionOverview(sessionId) })
      }
    }
    const stop = openSessionEvents(sessionId, readCursor(), (event, live) => {
      if (event.type === SWARM_UPDATED) {
        setSwarmAvailable(true)
        void refreshSwarm()
        return
      }
      if (event.seq && event.seq <= (cachedHistory()?.replay_cursor ?? 0)) return
      notify(event, live)
      if ((workerOwner || (cloud && bot)) && (event.type === 'permission_request' || event.type === 'permission_response')) {
        void queryClient.invalidateQueries({ queryKey: keys.botThreads(workerOwner || sessionId) })
      }
      if (bot && event.artifact?.presented && (event.artifact.kind === 'artifact' || event.artifact.kind === 'app')) {
        void queryClient.invalidateQueries({ queryKey: keys.botArtifacts(sessionId) })
      }
      if (event.artifact?.kind === 'plugin-view') {
        void queryClient.invalidateQueries({ queryKey: keys.threadPluginViews(sessionId) })
      }
      overviewChanged ||= ['agent_session', 'agent_task', 'provider_subagent'].includes(event.type) || event.artifact?.kind === 'plugin-view'
      // 'assistant' and user/session lifecycle events are refresh signals, not transcript rows.
      if (event.type === 'queue_updated') {
        queueChanged = true
        if (cloud) refreshHistory(event.seq)
      } else if (event.type === 'message_reactions_updated') {
        if (event.message_id) applyMessageReactions(queryClient, sessionId, { message_id: event.message_id, reactions: event.reactions ?? [] })
        if (cloud) refreshHistory(event.seq)
      } else if (event.type === 'assistant') {
        refetchMessages(event.seq)
      } else if (isSessionRefreshEventType(event.type)) {
        queueChanged = true
        refreshHistory(event.seq)
      } else {
        pending.push(event)
        const state = (event.acp?.state ?? '').toLowerCase()
        const localStatus = !cloud && event.type === 'acp' && event.acp?.id === sessionId
        if (localStatus) {
          queueChanged ||= !bot && !acpRunning && state === 'running'
          acpRunning = state === 'running'
        }
        // turn finished: settle running state immediately and refetch persisted rows
        if (event.type === 'acp' && ['idle', 'failed', 'cancelled'].includes(state)) {
          if (localStatus) {
            const nextStatus = threadState(state)
            const nextError = state === 'failed' ? event.acp?.error?.trim() || undefined : undefined
            queryClient.setQueryData<SessionMessages>(keys.sessionMessages(sessionId), (prev) =>
              prev
                ? {
                    ...prev,
                    acp_state: state,
                    ...(state === 'failed' && nextError ? { acp_error: nextError } : {}),
                    session: prev.session.status === 'running'
                      ? {
                          ...prev.session,
                          status: nextStatus,
                          ...(state === 'failed' && nextError ? { error: nextError } : {}),
                        }
                      : prev.session,
                  }
                : prev,
            )
          }
          refetchMessages(event.seq)
        }
      }
      if (queueChanged || pending.length) flushTimer ??= setTimeout(flush, 50)
      listsTimer ??= setTimeout(invalidateLists, 500)
    }, (connected, available) => {
      if (!connected) {
        setLive(false)
        generation++
        return
      }
      const reconnected = connectedOnce
      setSwarmAvailable(available ?? 'legacy')
      connectedOnce = true
      if (!cloud || reconnected) void refreshSessionQueue(queryClient, sessionId)
      if (bot || reconnected) refreshHistory()
      if (reconnected) void refreshSwarm()
    }, () => cachedHistory()?.replay_cursor ?? 0, async () => {
      const replay = generation
      flush()
      // Replayed message frames only request history. Draw that history
      // before marking subsequent rows as live arrivals.
      if (refreshTimer) flushHistory()
      if (refreshing) await refreshing
      notifyManager.schedule(() => {
        if (!stopped && replay === generation) setLive(true)
      })
    })
    return () => {
      stopped = true
      setLive(false)
      stop()
      clearTimeout(refreshTimer)
      if (flushTimer !== null) {
        clearTimeout(flushTimer)
        flush()
      }
      if (listsTimer !== null) clearTimeout(listsTimer)
    }
  }, [sessionId, ready, queryClient, bot, workerOwner, cloud, historyRevision])
  return { swarmAvailable, live, workerQuestions }
}
