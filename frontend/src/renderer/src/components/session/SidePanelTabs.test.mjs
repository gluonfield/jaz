import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { build as viteBuild } from 'vite'
import { viteSuffixes } from '../../../../../scripts/fixtures/vite-suffixes.mjs'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('the showing tab stands out on its panel, the others stay quiet until pointed at, and every close stays reachable', async () => {
  const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
  const runs = join(frontend, '../runs/')
  const fixtures = join(frontend, 'scripts/fixtures/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'side-panel-tabs-'))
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
    // What a tab paints comes from the app's real styles and theme tokens.
    const styles = await viteBuild({
      configFile: false,
      root: frontend,
      logLevel: 'silent',
      plugins: [tailwindcss({ optimize: false })],
      build: { write: false, rollupOptions: { input: join(frontend, 'src/renderer/src/styles/globals.css') } },
    })
    const css = styles.output.find(({ fileName }) => fileName.endsWith('.css'))
    await writeFile(join(output, 'styles.css'), css.source)
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output, join(fixtures, 'side-panel-tabs-driver.mjs')], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    const theme = {
      closes: { 'Plan.md': '0', 'main.go': '1', 'notes.txt': '0' },
      active: true,
      quiet: [0, 0],
      hovered: { close: '1', shows: true, belowActive: true },
    }
    const actual = JSON.parse(stdout)
    const { samples, ...result } = actual.result
    expect({ ...actual, result }, JSON.stringify(samples)).toEqual({
      seen: false,
      result: {
        themes: { light: theme, dark: theme },
        tabbed: { label: 'Close Plan.md', opacity: '1' },
      },
    })
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
