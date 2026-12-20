import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('New Chat can remove an unlisted project repository and send only the added repository', async () => {
  const { result, seen } = await offscreen('machine-access', 'thread-repos')
  expect(seen).toBe(false)
  expect(result.thread.git_repos).toEqual([{ repo: 'acme/later', repo_id: 13 }])
}, 30_000)
