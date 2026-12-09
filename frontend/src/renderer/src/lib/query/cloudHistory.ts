import type { QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/response'
import { getCloudHistoryDelta, getLatestThreadHistory } from '@/lib/api/sessions'
import type { SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { historyReplayCursor, mergeHistoryDelta } from '@/lib/sessionHistory'

export const mirroredHistory = new WeakMap<SessionMessages, boolean>()

export async function refreshCloudHistory(
  client: QueryClient,
  id: string,
  preferMirror: boolean,
  signal: AbortSignal,
): Promise<{ history: SessionMessages; snapshot: boolean }> {
  const key = keys.sessionMessages(id)
  const current = client.getQueryData<SessionMessages>(key)
  if (!current) {
    const initial = await getLatestThreadHistory(id, preferMirror, signal)
    if (!('pages' in initial)) return { history: initial, snapshot: true }
    const [base, ...deltas] = initial.pages
    const history = deltas.reduce(mergeHistoryDelta, base)
    mirroredHistory.set(history, initial.checkpoint)
    return { history, snapshot: false }
  }

  const checkpoint = mirroredHistory.get(current)
  mirroredHistory.delete(current)
  const cachedCursor = historyReplayCursor(current)
  let cursor = cachedCursor
  if (!checkpoint && current.session.backend === 'cloud' && current.history_revision && cursor !== undefined) {
    const deltas: SessionMessages[] = []
    try {
      for (;;) {
        const page = await getCloudHistoryDelta(id, cursor, deltas.at(-1) ?? current, signal)
        if (!page) break
        deltas.push(page)
        const next = historyReplayCursor(page)
        if (next === undefined || next <= cursor || next >= (page.server_head_seq ?? next)) break
        cursor = next
      }
      signal.throwIfAborted()
      const latest = client.getQueryData<SessionMessages>(key) ?? current
      return { history: deltas.reduce(mergeHistoryDelta, latest), snapshot: false }
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) throw error
    }
  }

  const history = await getLatestThreadHistory(id, false, signal)
  if ('pages' in history) throw new Error('Expected a Cloud history snapshot')
  const latestCursor = historyReplayCursor(history)
  const rewound = cachedCursor !== undefined && latestCursor !== undefined && latestCursor < cachedCursor
  if (rewound && history.history_revision >= current.history_revision) {
    signal.throwIfAborted()
    client.setQueryData(keys.sessionEvents(id), [])
    if (history.history_revision === current.history_revision) return { history, snapshot: false }
  }
  return { history, snapshot: true }
}
