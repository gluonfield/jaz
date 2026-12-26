import { expect } from 'bun:test'
import { build, readableStreamToText, spawn } from 'bun'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { build as viteBuild } from 'vite'
import { electron } from '../test-electron.mjs'
import { viteSuffixes } from './vite-suffixes.mjs'

const frontend = fileURLToPath(new URL('../../', import.meta.url))
const fixtures = join(frontend, 'scripts/fixtures/')

// Runs a fixture script hidden in Electron, in a directory of its own that
// `prepare` fills, and returns what the script printed.
export async function hiddenElectron(name, script, prepare, { args = [], timeout = 15_000 } = {}) {
  const started = Date.now()
  const runs = join(frontend, '../runs/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, `${name}-`))
  try {
    await prepare(output)
    const child = spawn([electron, join(fixtures, script), output, ...args], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: Math.max(1, timeout - (Date.now() - started)),
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, readableStreamToText(child.stdout), readableStreamToText(child.stderr)])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    return JSON.parse(stdout)
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}

// Runs a fixture, wearing the app's compiled styles, hidden in Electron under
// its driver, or another driving the same page, and returns what it found.
// `stubs` swaps app modules at an external boundary for fixture modules.
export function offscreen(name, driver = name, stubs = {}, timeout = 15_000) {
  return hiddenElectron(name, 'offscreen-main.mjs', async (output) => {
    const built = await build({
      entrypoints: [join(fixtures, `${name}-renderer.tsx`)],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
      plugins: [viteSuffixes, {
        name: 'stubs',
        setup(builder) {
          builder.onResolve({ filter: /^@\// }, ({ path }) => (stubs[path] ? { path: join(fixtures, stubs[path]) } : undefined))
        },
      }],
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
  }, { args: driver ? [join(fixtures, `${driver}-driver.mjs`)] : [], timeout })
}
