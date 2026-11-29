import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('Chromium hides the decodable Google fallback and displays valid favicons', async () => {
  const runs = fileURLToPath(new URL('../../../../../../runs/', import.meta.url))
  const fixtures = fileURLToPath(new URL('../../../../../scripts/fixtures/', import.meta.url))
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'favicon-'))
  try {
    await build({
      entrypoints: [join(fixtures, 'favicon-renderer.tsx')],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
    })
    const child = spawn([electron, join(fixtures, 'favicon-main.mjs'), output], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 20_000)
