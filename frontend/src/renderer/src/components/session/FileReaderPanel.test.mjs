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
  const viewer = { viewer: true, text: null }
  expect(await offscreen('side-panel', 'side-panel-models')).toEqual({
    seen: false,
    result: { connected: viewer, disconnected: { viewer: false, text: 'ISO-10303-21;' }, reconnected: viewer },
  })
}, 30_000)

test('file tabs give audio and video to the native player without fetching a text or blob preview', async () => {
  const { seen, result } = await offscreen('side-panel', 'side-panel-media')
  expect(seen).toBe(false)
  expect(result.reads).toEqual([])
  const files = (type) => result.sources.filter(({ kind }) => kind === type).map(({ name }) => name)
  expect(files('audio')).toEqual(['Voice #1.MP3', 'sample.wav', 'song.m4a', 'speech.aac', 'audio.ogg', 'album.flac'])
  expect(files('video')).toEqual(['Demo clip.MP4', 'demo.webm', 'demo.mov'])
  for (const { name, src, preload } of result.sources) {
    expect(preload).toBe('metadata')
    const url = new URL(src)
    expect(url.pathname).toBe('/v1/sessions/thread/file')
    expect(url.searchParams.get('path')).toBe('/work/' + name)
    expect(url.searchParams.get('raw')).toBe('1')
  }
}, 30_000)
