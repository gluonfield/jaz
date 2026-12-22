import { expect, test } from 'bun:test'
import { build } from 'bun'
import { fileURLToPath } from 'node:url'
import { hiddenElectron } from '../../../../../scripts/fixtures/offscreen.mjs'
import { viteSuffixes } from '../../../../../scripts/fixtures/vite-suffixes.mjs'

test('onboarding and General Settings share one opt-in for telemetry', async () => {
  const check = await hiddenElectron('onboarding-telemetry', 'offscreen-main.mjs', async (outdir) => {
    const built = await build({
      entrypoints: [fileURLToPath(new URL('../../../../../scripts/fixtures/onboarding-telemetry-renderer.tsx', import.meta.url))],
      target: 'browser',
      outdir,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{"VITE_POSTHOG_TOKEN":"test-token"}' },
      plugins: [viteSuffixes],
    })
    expect(built.logs).toEqual([])
  }, { args: [fileURLToPath(new URL('../../../../../scripts/fixtures/onboarding-telemetry-driver.mjs', import.meta.url))] })
  expect(check).toEqual({ result: true, seen: false })
}, 20_000)
