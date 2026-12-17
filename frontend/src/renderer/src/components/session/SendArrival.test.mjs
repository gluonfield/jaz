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

// The rows above a sent message start where they stood and rise steadily to
// the end of the thread over several frames.
function expectGlide(path) {
  expect(Math.abs(path[0])).toBeLessThan(2)
  expect(path.filter((top, index) => top < path[index - 1] - 1)).toEqual([])
  expect(new Set(path).size).toBeGreaterThan(4)
}

test('a sent message comes in once while history stays still, in a thread and a bot chat', async () => {
  const { seen, result } = await offscreen('send-arrival')
  const still = { opened: 0, paged: 0, reopened: 0 }
  const settled = { sameRow: true, sameFile: true, row: 0, glides: 0, pinned: true }
  for (const { path, ...chat } of [result.moving.thread, result.moving.bot]) {
    expect(chat).toEqual({ ...still, sending: { entrance: [['opacity', 'transform']], glides: 1, pinned: true, file: true }, settled })
    expectGlide(path)
  }
  for (const chat of [result.reduced.thread, result.reduced.bot]) {
    expect(chat).toEqual({ ...still, sending: { entrance: [['opacity']], glides: 0, pinned: true, file: true }, settled, path: expect.any(Array) })
  }
  expect(seen).toBe(false)
}, 60_000)
