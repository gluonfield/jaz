import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { build as viteBuild } from 'vite'
import { viteSuffixes } from '../../../../../scripts/fixtures/vite-suffixes.mjs'
import { electron } from '../../../../../scripts/test-electron.mjs'

const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
const fixtures = join(frontend, 'scripts/fixtures/')

// Runs a fixture, wearing the app's compiled styles, hidden in Electron under
// its driver, and returns what the driver found.
async function offscreen(name) {
  const runs = join(frontend, '../runs/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, `${name}-`))
  try {
    const built = await build({
      entrypoints: [join(fixtures, `${name}-renderer.tsx`)],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
      plugins: [viteSuffixes],
    })
    expect(built.logs).toEqual([])
    const styles = await viteBuild({
      configFile: false,
      root: frontend,
      logLevel: 'silent',
      plugins: [tailwindcss({ optimize: false })],
      build: { write: false, rollupOptions: { input: join(frontend, 'src/renderer/src/styles/globals.css') } },
    })
    const css = styles.output.find(({ fileName }) => fileName.endsWith('.css'))
    await writeFile(join(output, 'styles.css'), css.source)
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output, join(fixtures, `${name}-driver.mjs`)], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    return JSON.parse(stdout)
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}

test('a pinned bot opens only from its own tile while the faces around it move', async () => {
  expect(await offscreen('pinned-bots')).toEqual({
    seen: false,
    result: { strays: [], moving: true, opened: ['/bots/a', '/bots/b'] },
  })
}, 30_000)

test('bot faces jump, cheer and ring without anything around them cutting a pose short', async () => {
  const whole = [0, 0, 0, 0]
  expect(await offscreen('bot-reach')).toEqual({
    seen: false,
    result: {
      cut: {
        '/bots/a': whole,
        '/bots/b': whole,
        '/bots/c': whole,
        '/bots/d': whole,
        '/bots/e': whole,
        '/bots/f': whole,
        '/bots/g': whole,
        details: whole,
      },
      still: [],
      scale: '1.03',
    },
  })
}, 30_000)
