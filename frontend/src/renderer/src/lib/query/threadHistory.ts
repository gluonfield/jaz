import type { QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/response'
import { getThreadHistoryDelta, getLatestThreadHistory } from '@/lib/api/sessions'
import type { SessionMessages } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { mergeHistoryDelta } from '@/lib/sessionHistory'

export const mirroredHistory = new WeakMap<SessionMessages, boolean>()

export async function refreshThreadHistory(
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
  if (!checkpoint && current.history_revision && current.history_view) {
    const deltas: SessionMessages[] = []
    try {
      for (;;) {
        const previous = deltas.at(-1) ?? current
        const page = await getThreadHistoryDelta(id, previous, signal)
        if (!page) break
        if (page.history_revision !== current.history_revision || page.replay_cursor < previous.replay_cursor) {
          throw new ApiError(409, 'History changed')
        }
        deltas.push(page)
        if (page.replay_cursor === previous.replay_cursor || page.replay_cursor >= page.server_head_seq) break
      }
      signal.throwIfAborted()
      const latest = client.getQueryData<SessionMessages>(key) ?? current
      if (latest.history_revision !== current.history_revision || latest.replay_cursor > current.replay_cursor) {
        return { history: latest, snapshot: false }
      }
      return { history: deltas.reduce(mergeHistoryDelta, latest), snapshot: false }
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) throw error
    }
  }

  const history = await getLatestThreadHistory(id, false, signal)
  if ('pages' in history) throw new Error('Expected a thread history snapshot')
  if (history.replay_cursor < current.replay_cursor && history.history_revision >= current.history_revision) {
    signal.throwIfAborted()
    client.setQueryData(keys.sessionEvents(id), [])
    if (history.history_revision === current.history_revision) return { history, snapshot: false }
  }
  return { history, snapshot: true }
}
