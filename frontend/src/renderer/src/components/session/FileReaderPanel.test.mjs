import { expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

test('a multi-MiB HTML file runs through its last module in the artifact sandbox and saves the original page', async () => {
  expect(await offscreen('side-panel', 'side-panel-html')).toEqual({
    seen: false,
    result: {
      loaded: { inHead: true, blocked: 'base-uri', opaqueURL: true, referrer: '', bridge: 'function', assets: 'undefined' },
      isolated: true,
      retained: true,
      replaced: true,
      sandbox: 'allow-scripts allow-forms',
      saved: true,
    },
  })
}, 30_000)

test('a file tab shows only its file, and its tab menu carries the file actions', async () => {
  expect(await offscreen('side-panel', null)).toEqual({
    seen: false,
    result: {
      empty: ['Path to a file'],
      source: {
        chrome: [],
        title: '/work/src/main.go',
        menu: ['Copy path', 'Open folder', 'Download file', 'Close', 'revealed /work/src/main.go'],
      },
      document: {
        chrome: [],
        menu: ['Copy path', 'Open folder', 'Download file', 'Save as artifact', 'Close', 'Close other tabs'],
      },
      saved: { kind: 'document', markdown: '# Launch plan\n\nShip on Friday. Then rest.\n', source: '/work/docs/Plan.md' },
      failed: { text: 'Couldn’t save your edits.Retry', chrome: ['Retry'], retried: 'PUT' },
    },
  })
}, 30_000)

test('a STEP model opens in the 3D model viewer while it is connected, and as text once it is disconnected', async () => {
  const viewer = { controls: ['Iso', 'Top', 'Front', 'Right'], text: null }
  expect(await offscreen('side-panel', 'side-panel-models')).toEqual({
    seen: false,
    result: { connected: viewer, disconnected: { controls: [], text: 'ISO-10303-21;' }, reconnected: viewer },
  })
}, 30_000)

test('file tabs give videos to the native player without fetching a text or blob preview', async () => {
  const { seen, result } = await offscreen('side-panel', 'side-panel-videos')
  expect(seen).toBe(false)
  expect(result.reads).toEqual([])
  const files = ['/work/Demo clip.MP4', '/work/demo.webm', '/work/demo.mov']
  expect(result.sources).toHaveLength(files.length)
  for (const [index, src] of result.sources.entries()) {
    const url = new URL(src)
    expect(url.pathname).toBe('/v1/sessions/thread/file')
    expect(url.searchParams.get('path')).toBe(files[index])
    expect(url.searchParams.get('raw')).toBe('1')
  }
}, 30_000)
