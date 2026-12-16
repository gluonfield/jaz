import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { build as viteBuild } from 'vite'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('a file dragged anywhere over a chat lights the whole chat steadily, and only the region that takes the drop', async () => {
  const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
  const runs = join(frontend, '../runs/')
  const fixtures = join(frontend, 'scripts/fixtures/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'file-drop-'))
  try {
    const built = await build({
      entrypoints: [join(fixtures, 'file-drop-renderer.tsx')],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
    })
    expect(built.logs).toEqual([])
    // Where a drag lands follows the app's real layout, so the fixture wears its styles.
    const styles = await viteBuild({
      configFile: false,
      root: frontend,
      logLevel: 'silent',
      plugins: [tailwindcss({ optimize: false })],
      build: { write: false, rollupOptions: { input: join(frontend, 'src/renderer/src/styles/globals.css') } },
    })
    const css = styles.output.find(({ fileName }) => fileName.endsWith('.css'))
    await writeFile(join(output, 'styles.css'), css.source)
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output, join(fixtures, 'file-drop-driver.mjs')], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    expect(JSON.parse(stdout)).toEqual({
      seen: false,
      result: {
        effects: { sidebar: 'none', message: 'copy', nested: 'copy', outside: 'none', canvas: 'none' },
        overMessage: { '#chat': 'whole' },
        crossingMessages: 1,
        crossingIntoComposer: 1,
        overNested: { '#uploads': 'whole' },
        overSidebar: {},
        overCanvas: {},
        leftWindow: {},
        afterDrop: {},
        attached: true,
        uploaded: [],
        entrance: { moving: true, reduced: false },
      },
    })
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
