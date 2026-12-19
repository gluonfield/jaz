import { describe, expect, test } from 'bun:test'
import { build } from 'bun'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { electron } from '../../scripts/test-electron.mjs'

const root = resolve(import.meta.dir, '../..')
const runs = resolve(root, '../runs/electron-lifecycle')
mkdirSync(runs, { recursive: true })
const output = mkdtempSync(join(runs, 'app-'))
symlinkSync(join(root, 'node_modules'), join(output, 'node_modules'), 'junction')
const bundle = await build({
  entrypoints: [join(root, 'src/main/index.ts')],
  outdir: output,
  target: 'node',
  format: 'cjs',
  external: ['electron', 'electron-updater'],
  loader: { '.html': 'text' },
  plugins: [{
    name: 'vite-assets',
    setup(builder) {
      builder.onResolve({ filter: /\?(asset|raw)$/ }, ({ path, resolveDir }) => ({
        path: resolve(resolveDir, path.split('?')[0]),
      }))
    },
  }],
})
if (!bundle.success) throw new AggregateError(bundle.logs)

describe.each(['dev', 'packaged'])('%s Electron shutdown', (mode) => {
  test.each(['early', 'duplicate', 'cancelled'])('handles %s quit', (scenario) => {
    const profile = join(output, mode + '-' + scenario)
    mkdirSync(profile)
    const pidFile = join(profile, 'local-backend.pid')
    writeFileSync(pidFile, 'previous session')
    const result = spawnSync(electron, [join(root, 'scripts/fixtures/lifecycle.mjs'), scenario, mode, '--jaz-app-shim'], {
      cwd: output,
      env: { ...process.env, TMPDIR: output, ELECTRON_RENDERER_URL: '' },
      encoding: 'utf8',
      timeout: 12_000,
      killSignal: 'SIGKILL',
    })
    expect(result.status, result.stderr).toBe(0)
    const expected = scenario === 'cancelled' ? ['retry', 'quit true'] : ['quit false']
    if (scenario === 'cancelled' && process.platform === 'darwin') expected.push('released Alt+Space')
    expect(result.stdout.trim().split(/\r?\n/)).toEqual(expected)
    expect(readFileSync(pidFile, 'utf8')).toBe('previous session')
  }, 15_000)
})
