import type { HistoryCursor, HistoryValidators } from '@/lib/api/canonicalThreadTypes'

export function historyPage(head: number, oldest = head, hasEarlier = false): HistoryCursor & HistoryValidators & { latest_event_seq: number } {
  return {
    latest_event_seq: head,
    server_head_seq: head,
    replay_cursor: head,
    oldest_seq: oldest,
    has_earlier: hasEarlier,
    history_revision: 1,
    history_view: `view-${head}`,
    metadata_etag: 'metadata',
  }
}
