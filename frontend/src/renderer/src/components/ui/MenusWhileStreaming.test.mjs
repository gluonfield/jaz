import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('menus stay open while a reply streams, follow their trigger, and close when the user scrolls away', async () => {
  const runs = fileURLToPath(new URL('../../../../../../runs/', import.meta.url))
  const fixtures = fileURLToPath(new URL('../../../../../scripts/fixtures/', import.meta.url))
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'menus-'))
  try {
    const cloud = join(fixtures, 'menus-cloud.ts')
    const stubbed = new Set(['@/lib/cloudAccount', '@/lib/cloudSession', '@/components/connection/AddCloudWorkspaceModal'])
    const built = await build({
      entrypoints: [join(fixtures, 'menus-renderer.tsx')],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
      plugins: [{
        name: 'cloud-boundary',
        setup(builder) {
          builder.onResolve({ filter: /^@\// }, ({ path }) => (stubbed.has(path) ? { path: cloud } : undefined))
        },
      }],
    })
    expect(built.logs).toEqual([])
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    expect(JSON.parse(stdout)).toEqual({
      seen: false,
      result: {
        streamed: true,
        whileStreaming: { switcher: true, select: true, model: true, context: true, hover: true },
        followedScroll: { switcher: -40, select: -40, model: -40 },
        followedLayout: { switcher: 30, select: 30, model: 30 },
        afterWheel: { switcher: true, select: true, model: true, context: false, hover: false },
      },
    })
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
