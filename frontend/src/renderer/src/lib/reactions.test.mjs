import { expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { keys } from './query/keys'
import { applyMessageReactions, reactionMessageId, toggledReactions } from './reactions'
import { eventAnchor, messageAnchor } from './reply'

const mine = (emoji) => ({ emoji, count: 1, reacted_by_me: true })
const theirs = (emoji, count) => ({ emoji, count, reacted_by_me: false })

test('a reaction change lands on the one message it names, in loaded history and among live events', () => {
  const client = new QueryClient()
  const message = { seq: 12, role: 'user', content: 'Ship it', blocks: [], created_at: '2026-11-29T09:00:00Z' }
  const written = { session_id: 't', seq: 30, projection_key: 'acp_message:t:4', type: 'acp_message', content: 'Shipped.', at: '2026-11-29T09:01:00Z' }
  const said = { session_id: 't', seq: 41, type: 'room_message', room_message: { speaker: 'bot', text: 'Done.' }, at: '2026-11-29T09:02:00Z' }
  const other = { ...said, seq: 12 }
  client.setQueryData(keys.sessionMessages('t'), { messages: [message], events: [written, other] })
  client.setQueryData(keys.sessionEvents('t'), [said])
  const history = () => client.getQueryData(keys.sessionMessages('t'))
  const live = () => client.getQueryData(keys.sessionEvents('t'))
  const set = (anchor, reactions) => applyMessageReactions(client, 't', { message_id: reactionMessageId(anchor), reactions })

  set(messageAnchor(message), [mine('👍')])
  set(eventAnchor(written), [theirs('🚀', 3)])
  set(eventAnchor(said), [mine('❤️'), theirs('‼️', 2)])
  expect(history().messages[0].reactions).toEqual([mine('👍')])
  expect(history().events.map((event) => event.reactions)).toEqual([[theirs('🚀', 3)], undefined])
  expect(live()[0].reactions).toEqual([mine('❤️'), theirs('‼️', 2)])

  set(messageAnchor(message), [])
  expect(history().messages[0]).toEqual(message)

  applyMessageReactions(client, 'unopened', { message_id: '12', reactions: [mine('👍')] })
  expect(client.getQueryData(keys.sessionMessages('unopened'))).toBeUndefined()
})

test('giving an emoji joins the people who gave it, and taking it back leaves theirs', () => {
  const shown = [mine('👍'), theirs('🚀', 2)]
  expect(toggledReactions(shown, '❤️')).toEqual([...shown, mine('❤️')])
  expect(toggledReactions(shown, '👍')).toEqual([theirs('🚀', 2)])
  const joined = toggledReactions(shown, '🚀')
  expect(joined).toEqual([mine('👍'), { emoji: '🚀', count: 3, reacted_by_me: true }])
  expect(toggledReactions(joined, '🚀')).toEqual(shown)
})
