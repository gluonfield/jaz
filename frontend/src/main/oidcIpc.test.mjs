import { expect, test } from 'bun:test'
import { build } from 'bun'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electron } from '../../scripts/test-electron.mjs'

test('Electron OIDC and connection IPC follow the committed Jaz document', async () => {
  const runs = fileURLToPath(new URL('../../../runs/oidc-ipc/', import.meta.url))
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'check-'))
  const bundle = await build({
    entrypoints: [
      fileURLToPath(new URL('../../scripts/fixtures/oidc-ipc-main.ts', import.meta.url)),
      fileURLToPath(new URL('../preload/index.ts', import.meta.url)),
    ],
    tsconfig: fileURLToPath(new URL('../../tsconfig.node.json', import.meta.url)),
    outdir: output,
    naming: '[name].cjs',
    target: 'node',
    format: 'cjs',
    external: ['electron'],
  })
  if (!bundle.success) throw new AggregateError(bundle.logs)
  await writeFile(join(output, 'Jaz renderer.html'), '<!doctype html><title>Jaz fixture</title>')
  const env = { ...process.env, TMPDIR: output }
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(electron, [join(output, 'oidc-ipc-main.cjs')], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000, killSignal: 'SIGKILL' })
  const log = []
  child.stdout.on('data', (chunk) => log.push(chunk))
  child.stderr.on('data', (chunk) => log.push(chunk))
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  expect(code, Buffer.concat(log).toString()).toBe(0)
}, 20_000)
