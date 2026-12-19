import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('the side panel New tab opens addresses, Google searches, tools and artifacts in its own place', async () => {
  const tools = ['Files', 'Browser', 'Terminal', 'Code diff']
  const url = 'https://example.com/pricing'
  const google = 'https://www.google.com/search?q='
  expect(await offscreen('new-tab')).toEqual({
    seen: false,
    result: {
      empty: { tabs: [], options: [...tools, 'Pipeline', 'Policy tracker', 'Artifact 8', 'Artifact 7', 'Artifact 6', 'Artifact 5', 'Artifact 4'], focused: false, icon: 'search' },
      added: { tabs: ['New tab'], focused: true },
      website: { options: [], icon: 'globe, swapped in' },
      opened: [url],
      reused: [url, 'New tab'],
      down: 'Code diff',
      up: 'Terminal',
      matched: { options: ['Artifact 1'], selected: null, icon: ['google, swapped in', 'google'] },
      file: { options: [], icon: 'file-text, swapped in' },
      cleared: { value: '', selected: null, options: 11, icon: 'search, swapped in' },
      around: ['Artifact 4', null, 'Files'],
      picked: [url, 'Code diff'],
      unmatched: { options: [], expanded: 'false' },
      entered: [`${google}sheet%20metal%20%26%202026`, '/work/a b.html', 'Artifact 1', `${google}terminal`],
      closed: { tabs: [], options: tools },
    },
  })
}, 30_000)
