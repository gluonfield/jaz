import { put } from './client'

interface ThreadStatePatch {
  pinned?: boolean
  archived?: boolean
  unread?: boolean
  last_read_seq?: number
}

export function updateThreadUserState(threadId: string, patch: ThreadStatePatch) {
  return put<void>(`/v1/threads/${encodeURIComponent(threadId)}/user-state`, patch)
}
