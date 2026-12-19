import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the side panel New tab opens addresses, Google searches, tools and artifacts in its own place', async () => {
  const tools = ['Files', 'Browser', 'Terminal', 'Code diff']
  const url = 'https://example.com/pricing'
  const google = 'https://www.google.com/search?q=sheet%20metal%20%26%202026'
  expect(await offscreen('new-tab')).toEqual({
    seen: false,
    result: {
      empty: { tabs: [], options: [...tools, 'Pipeline', 'Policy tracker', 'Artifact 8', 'Artifact 7', 'Artifact 6', 'Artifact 5', 'Artifact 4'], focused: false },
      added: { tabs: ['New tab'], focused: true },
      address: 'Open example.com/pricing',
      opened: [url],
      reused: [url, 'New tab'],
      down: 'Code diff',
      up: 'Terminal',
      found: { selected: 'Search Google for artifact 1', options: ['Search Google for artifact 1', 'Artifact 1'] },
      file: ['Open /work/a b.html'],
      cleared: { value: '', selected: null, options: 11 },
      wrapped: ['Artifact 4', 'Files'],
      picked: [url, 'Code diff'],
      query: ['Search Google for sheet metal & 2026'],
      searched: [url, 'Code diff', google],
      artifact: 'Artifact 1',
      closed: { tabs: [], options: tools },
    },
  })
}, 30_000)
