import { expect, test } from 'bun:test'
import { visibleSessionQueue } from './sessionQueue'

test('a shared thread reconciles request IDs within each sender', () => {
  const message = { text: 'Review the draft' }
  const submitted = { id: 'turn-a', actor_user_id: 'a', client_request_id: 'request-1', message }
  const queued = { ...submitted, id: 'turn-b', actor_user_id: 'b' }
  const history = [{ role: 'user', from_user: true, actor_user_id: 'a', client_message_id: 'request-1', content: message.text }]
  const snapshot = { queue: [submitted, queued], pending_steers: [] }
  expect(visibleSessionQueue({}, snapshot, history).prompts).toEqual([{ ...message, id: 'turn-b' }])
})
