import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent, useState } from 'react'
import { isCloudApiSession } from '@/lib/api/client'
import { SWARM_UPDATED } from '@/lib/api/swarm'
import { openSessionEvents } from '@/lib/api/sse'
import type { SessionEvent, SessionMessages } from '@/lib/api/types'
import { invalidateSessionTurnQueries } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import { applyMessageReactions } from '@/lib/reactions'
import { isSessionRefreshEventType, mergeSessionEvent } from '@/lib/sessionEvents'
import { historyReplayCursor, isLocalBotHistory, reconcileLiveHistory } from '@/lib/sessionHistory'

// Subscribes to a session's SSE stream while mounted; events accumulate in
// the query cache. Cache writes are batched and sidebar invalidations
// debounced so a busy turn costs one render per flush, not one per event.
export function useSessionEvents(
  sessionId: string,
  history: SessionMessages | undefined,
  onEvent?: (event: SessionEvent) => void,
) {
  const queryClient = useQueryClient()
  const [swarmAvailable, setSwarmAvailable] = useState<boolean | undefined>(false)
  const afterSeq = historyReplayCursor(history)
  const localBot = isLocalBotHistory(history)
  const cloud = history?.session.backend === 'cloud' || isCloudApiSession()
  const historyRevision = history?.replay_cursor !== undefined ? history.history_revision : undefined
  const ready = afterSeq !== undefined
  const hydratedEvents = history?.events
  const readCursor = useEffectEvent(() => afterSeq ?? 0)
  const notify = useEffectEvent((event: SessionEvent) => onEvent?.(event))

  const pruneHydrated = useEffectEvent(() => {
    if (!history) return
    queryClient.setQueryData<SessionEvent[]>(keys.sessionEvents(sessionId), (prev) => prev && reconcileLiveHistory(prev, history))
  })
  useEffect(() => pruneHydrated(), [sessionId, afterSeq, hydratedEvents])

  useEffect(() => {
    if (!ready) return
    let connectedOnce = false
    let disconnected = false
    let stopped = false
    const historyKey = keys.sessionMessages(sessionId)
    const cachedHistory = () => queryClient.getQueryData<SessionMessages>(historyKey)
    const swarm = { queryKey: keys.sessionSwarm(sessionId) }
    let swarmTimer: ReturnType<typeof setTimeout> | undefined
    const refreshSwarm = async () => {
      if (queryClient.isFetching(swarm)) {
        // Join the pending read before requesting changes it may have missed.
        await queryClient.refetchQueries({ ...swarm, type: 'active' }, { cancelRefetch: false })
      }
      swarmTimer = undefined
      if (stopped) return
      setSwarmAvailable(true)
      void queryClient.invalidateQueries(swarm)
    }
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    let refreshThrough = 0
    const refreshHistory = (seq = 0) => {
      if (!cloud) {
        void queryClient.invalidateQueries({ queryKey: historyKey })
        return
      }
      refreshThrough = Math.max(refreshThrough, seq)
      refreshTimer ??= setTimeout(async () => {
        refreshTimer = undefined
        const through = refreshThrough
        refreshThrough = 0
        const inFlight = queryClient.isFetching({ queryKey: historyKey }) > 0
        await queryClient.invalidateQueries({ queryKey: historyKey }, { cancelRefetch: false })
        if (!stopped && inFlight && (historyReplayCursor(cachedHistory()) ?? 0) < through) {
          void queryClient.invalidateQueries({ queryKey: historyKey }, { cancelRefetch: false })
        }
      }, 50)
    }
    const refetchMessages = (seq?: number) => {
      void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
      refreshHistory(seq)
      invalidateSessionTurnQueries(queryClient, sessionId, cloud, { includeOverview: true, includeLoops: true })
    }
    let pending: SessionEvent[] = []
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    let listsTimer: ReturnType<typeof setTimeout> | null = null
    let overviewChanged = false
    const flush = () => {
      flushTimer = null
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
    const stop = openSessionEvents(sessionId, readCursor(), (event: SessionEvent) => {
      if (event.type === SWARM_UPDATED) {
        swarmTimer ??= setTimeout(refreshSwarm, 50)
        return
      }
      if (event.seq && event.seq <= (historyReplayCursor(cachedHistory()) ?? 0)) return
      notify(event)
      if (event.artifact?.kind === 'plugin-view') {
        void queryClient.invalidateQueries({ queryKey: keys.threadPluginViews(sessionId) })
      }
      overviewChanged ||= ['agent_session', 'agent_task', 'provider_subagent'].includes(event.type) || event.artifact?.kind === 'plugin-view'
      // 'assistant' and user/session lifecycle events are refresh signals, not transcript rows.
      if (event.type === 'queue_updated') {
        void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
        if (cloud) refreshHistory(event.seq)
      } else if (event.type === 'message_reactions_updated') {
        if (event.message_id) applyMessageReactions(queryClient, sessionId, { message_id: event.message_id, reactions: event.reactions ?? [] })
        if (cloud) refreshHistory(event.seq)
      } else if (event.type === 'assistant') {
        refetchMessages(event.seq)
      } else if (isSessionRefreshEventType(event.type)) {
        void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
        refreshHistory(event.seq)
      } else {
        pending.push(event)
        flushTimer ??= setTimeout(flush, 50)
        // turn finished: settle running state immediately and refetch persisted rows
        const state = (event.acp?.state ?? '').toLowerCase()
        if (event.type === 'acp' && ['idle', 'failed', 'cancelled'].includes(state)) {
          if (!cloud && event.acp?.id === sessionId) {
            const nextStatus = state === 'failed' ? 'error' : state === 'cancelled' ? 'interrupted' : 'idle'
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
      listsTimer ??= setTimeout(invalidateLists, 500)
    }, (connected, available) => {
      if (!connected) {
        if (connectedOnce) disconnected = true
        return
      }
      const reconnected = disconnected
      setSwarmAvailable(available)
      connectedOnce = true
      disconnected = false
      if (!cloud || reconnected) void queryClient.invalidateQueries({ queryKey: keys.sessionQueue(sessionId) })
      if (localBot || reconnected) refreshHistory()
      if (reconnected) void queryClient.invalidateQueries(swarm)
    }, () => historyReplayCursor(cachedHistory()) ?? 0)
    return () => {
      stopped = true
      stop()
      if (swarmTimer !== undefined) {
        clearTimeout(swarmTimer)
        void queryClient.invalidateQueries({ ...swarm, refetchType: 'none' })
      }
      clearTimeout(refreshTimer)
      if (flushTimer !== null) clearTimeout(flushTimer)
      // Don't drop a partial batch on unmount: the cache outlives this page.
      if (pending.length) flush()
      if (listsTimer !== null) clearTimeout(listsTimer)
    }
  }, [sessionId, ready, queryClient, localBot, cloud, historyRevision])
  return swarmAvailable
}
