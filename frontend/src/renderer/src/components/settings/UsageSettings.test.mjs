import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { build as viteBuild } from 'vite'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('usage bars span the chart in every period, cost shows only when priced, and model names stay whole', async () => {
  const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
  const runs = join(frontend, '../runs/')
  const fixtures = join(frontend, 'scripts/fixtures/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'usage-'))
  try {
    const built = await build({
      entrypoints: [join(fixtures, 'usage-renderer.tsx')],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
    })
    expect(built.logs).toEqual([])
    // Bar widths and table overflow follow the app's real styles.
    const styles = await viteBuild({
      configFile: false,
      root: frontend,
      logLevel: 'silent',
      plugins: [tailwindcss({ optimize: false })],
      build: { write: false, rollupOptions: { input: join(frontend, 'src/renderer/src/styles/globals.css') } },
    })
    const css = styles.output.find(({ fileName }) => fileName.endsWith('.css'))
    await writeFile(join(output, 'styles.css'), css.source)
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output, join(fixtures, 'usage-driver.mjs')], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    const { seen, result } = JSON.parse(stdout)
    const { month, week, hover, all, priced } = result
    expect(seen).toBe(false)
    expect([month.bars, week.bars, all.bars]).toEqual([30, 7, 27])
    for (const period of [month, week, all]) {
      expect(period.span).toBeGreaterThanOrEqual(95)
      expect(period.colors.length).toBeGreaterThanOrEqual(3)
      expect(period.colors).not.toContain('rgba(0, 0, 0, 0)')
      expect(period.clipped).toEqual([])
      expect(period.tableFits).toBe(true)
      expect(period.stats).toEqual(['Tokens', 'Per day', 'Cache hit rate'])
      expect(period.columns).not.toContain('Est. cost')
    }
    expect(hover.coversBar).toBe(false)
    expect(hover.text).toContain('Bot')
    expect(priced.stats).toEqual(['Tokens', 'Per day', 'Est. cost', 'Cache hit rate'])
    expect(priced.columns.at(-1)).toBe('Est. cost')
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
