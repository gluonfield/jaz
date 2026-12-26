import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'
import { viteSuffixes } from '../../../../../scripts/fixtures/vite-suffixes.mjs'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('a multi-MiB HTML file runs through its last module in the artifact sandbox and saves the original page', async () => {
  expect(await offscreen('side-panel', 'side-panel-html')).toEqual({
    seen: false,
    result: {
      loaded: { blocked: 'base-uri', opaqueURL: true, referrer: '', bridge: 'function', assets: 'undefined' },
      isolated: true,
      sandbox: 'allow-scripts allow-forms',
      saved: true,
    },
  })
}, 30_000)

test('a file tab shows only its file, and its tab menu carries the file actions', async () => {
  const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
  const runs = join(frontend, '../runs/')
  const fixtures = join(frontend, 'scripts/fixtures/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'reader-tab-menu-'))
  try {
    const built = await build({
      entrypoints: [join(fixtures, 'side-panel-renderer.tsx')],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
      plugins: [viteSuffixes],
    })
    expect(built.logs).toEqual([])
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    expect(JSON.parse(stdout)).toEqual({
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
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)

test('a STEP model opens in the 3D model viewer while it is connected, and as text once it is disconnected', async () => {
  const viewer = { controls: ['Iso', 'Top', 'Front', 'Right'], text: null }
  expect(await offscreen('side-panel', 'side-panel-models')).toEqual({
    seen: false,
    result: { connected: viewer, disconnected: { controls: [], text: 'ISO-10303-21;' }, reconnected: viewer },
  })
}, 30_000)
