import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('Tasks hides empty work and loads older history only at the end of expanded Resolved', async () => {
  const { seen, result } = await offscreen('bot-tasks', null, {}, 30_000)
  expect(seen).toBe(false)
  expect(result.idle).toContain('Approve report')
  expect(result.idle).not.toMatch(/Working|Nothing running|Load older threads/)
  expect(result.beforeScroll).toEqual([50])
  expect(result.beforeSecondScroll).toEqual([50, 100])
  expect(result.limits).toEqual([50, 100, 150])
  expect(result.opened).toBe('thread:101')
}, 35_000)
