import { put } from './client'

export interface ThreadUserState {
  thread_id?: string
  user_id?: string
  pinned?: boolean
  archived?: boolean
  unread?: boolean
  last_read_seq?: number
  personal_sources_enabled: boolean
}

type RawThreadUserState = Partial<ThreadUserState> & { ok?: boolean }

export async function updateThreadUserState(
  threadId: string,
  patch: Partial<Pick<ThreadUserState, 'pinned' | 'archived' | 'unread' | 'last_read_seq' | 'personal_sources_enabled'>>,
): Promise<ThreadUserState> {
  const response = await put<RawThreadUserState>(`/v1/threads/${encodeURIComponent(threadId)}/user-state`, patch)
  return {
    thread_id: response?.thread_id ?? threadId,
    user_id: response?.user_id,
    pinned: response?.pinned ?? patch.pinned,
    archived: response?.archived ?? patch.archived,
    unread: response?.unread ?? patch.unread,
    last_read_seq: response?.last_read_seq ?? patch.last_read_seq,
    personal_sources_enabled:
      typeof response?.personal_sources_enabled === 'boolean'
        ? response.personal_sources_enabled
        : Boolean(patch.personal_sources_enabled),
  }
}
