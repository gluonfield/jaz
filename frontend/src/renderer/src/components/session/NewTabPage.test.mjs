import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('the side panel New tab opens addresses, tools and searched artifacts in its own place', async () => {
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
      define: { 'import.meta.env': '{}', 'import.meta.url': 'location.href' },
      // The panel's other tabs use Vite import suffixes: raw text, and worker and
      // asset URLs that no New tab path loads. Nothing here reads layout, so
      // their stylesheets stay out.
      plugins: [{
        name: 'vite-suffixes',
        setup(builder) {
          builder.onLoad({ filter: /\.css$/, namespace: 'file' }, () => ({ contents: '', loader: 'js' }))
          builder.onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({ path: join(resolveDir, path.slice(0, -4)), namespace: 'raw' }))
          builder.onLoad({ filter: /.*/, namespace: 'raw' }, async ({ path }) => ({ contents: await readFile(path, 'utf8'), loader: 'text' }))
          builder.onResolve({ filter: /\?(worker|url)$/ }, ({ path }) => ({ path, namespace: 'unused' }))
          builder.onLoad({ filter: /.*/, namespace: 'unused' }, ({ path }) => ({ contents: path.endsWith('?worker') ? 'export default class {}' : 'export default ""', loader: 'js' }))
        },
      }],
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
        found: ['Artifact 1'],
        missing: { options: [], message: true },
        cleared: { value: '', selected: null, options: 11 },
        wrapped: ['Artifact 4', 'Files'],
        picked: [url, 'Code diff'],
        closed: { tabs: [], options: tools },
      },
    })
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
