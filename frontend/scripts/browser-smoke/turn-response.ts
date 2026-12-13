import type { TurnSubmission } from '@/lib/api/canonicalThreadTypes'

export function acceptedTurn(threadId: string, requestId: string) {
  const turn = {
    id: 'turn-' + requestId,
    thread_id: threadId,
    actor_user_id: 'user',
    client_request_id: requestId,
    status: 'running',
    created_at: new Date().toISOString(),
    turn_epoch: 1,
  }
  return Response.json({ turn, queued: false, replayed: false } satisfies TurnSubmission, { status: 201 })
}
