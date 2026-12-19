import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { viteSuffixes } from '../../../../../scripts/fixtures/vite-suffixes.mjs'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('the side panel New tab opens addresses, Google searches, tools and artifacts in its own place', async () => {
  const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
  const runs = join(frontend, '../runs/')
  const fixtures = join(frontend, 'scripts/fixtures/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'new-tab-'))
  try {
    const built = await build({
      entrypoints: [join(fixtures, 'new-tab-renderer.tsx')],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
      // The panel's other tabs use Vite import suffixes no New tab path loads.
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
    const tools = ['Files', 'Browser', 'Terminal', 'Code diff']
    const url = 'https://example.com/pricing'
    const google = 'https://www.google.com/search?q=sheet%20metal%20%26%202026'
    expect(JSON.parse(stdout)).toEqual({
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
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
