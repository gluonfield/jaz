import { expect, test } from 'bun:test'
import { swarmFeed } from '@/lib/swarmFeed'

const page = (...seqs) => seqs.map((seq) => ({ seq }))

test('fills the closest gap when the live board advances past the loaded history', () => {
  const live = page(8, 9, 10)
  const history = page(1, 2, 3, 4, 5)
  const first = swarmFeed(live, history)
  expect(first.before).toBe(8)

  const filled = swarmFeed(live, [...history, ...page(5, 6, 7, 8)])
  expect(filled.messages.map(({ seq }) => seq)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
  expect(filled.before).toBeUndefined()
})
