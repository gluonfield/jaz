import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { build as viteBuild } from 'vite'
import { viteSuffixes } from '../../../../../scripts/fixtures/vite-suffixes.mjs'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('Command-W closes the showing side-panel tab of every kind, asks before discarding edits, then closes the panel and only then the window, as it does on a page without a thread', async () => {
  const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
  const runs = join(frontend, '../runs/')
  const fixtures = join(frontend, 'scripts/fixtures/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'close-shortcut-'))
  try {
    const builds = await Promise.all([
      build({
        entrypoints: [join(fixtures, 'side-panel-renderer.tsx')],
        target: 'browser',
        outdir: output,
        naming: 'renderer.js',
        define: { 'import.meta.env': '{}' },
        plugins: [viteSuffixes],
      }),
      build({
        entrypoints: [join(frontend, 'src/main/closeShortcut.ts')],
        target: 'node',
        format: 'esm',
        external: ['electron'],
        outdir: output,
        naming: 'closeShortcut.mjs',
      }),
    ])
    expect(builds.flatMap((built) => built.logs)).toEqual([])
    // A reader lays its pages out with the app's real styles.
    const styles = await viteBuild({
      configFile: false,
      root: frontend,
      logLevel: 'silent',
      plugins: [tailwindcss({ optimize: false })],
      build: { write: false, rollupOptions: { input: join(frontend, 'src/renderer/src/styles/globals.css') } },
    })
    await writeFile(join(output, 'styles.css'), styles.output.find(({ fileName }) => fileName.endsWith('.css')).source)
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output, join(fixtures, 'close-shortcut-driver.mjs')], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    const opened = ['Plan.md', 'spec.pdf', 'deck.pptx', 'costs.xlsx', 'brief.docx', 'main.go', 'terminal', 'diff', 'app', 'published-app', 'preview', 'new']
    const tabs = opened.slice(1).map((from, index) => ({
      focus: { terminal: 'textarea', 'published-app': 'iframe' }[from] ?? null,
      from,
      showing: opened[index + 2] ?? null,
      tabs: opened.length - index - 2,
      open: true,
      asked: 2,
      closes: 0,
    }))
    expect(JSON.parse(stdout)).toEqual({
      seen: false,
      result: {
        opened,
        dialog: { from: 'Plan.md', showing: 'Plan.md', tabs: 12, open: true, asked: 0, closes: 0 },
        refused: { from: 'Plan.md', showing: 'Plan.md', tabs: 12, open: true, asked: 1, closes: 0 },
        discarded: { from: 'Plan.md', showing: 'spec.pdf', tabs: 11, open: true, asked: 2, closes: 0 },
        tabs,
        emptied: { from: null, showing: null, tabs: 0, open: false, asked: 2, closes: 0 },
        closed: { from: null, showing: null, tabs: 0, open: false, asked: 2, closes: 1 },
        overview: { from: 'notes.txt', showing: 'notes.txt', tabs: 1, open: false, asked: 2, closes: 1 },
        away: 2,
      },
    })
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
