import { expect, test } from 'bun:test'
import { build } from 'bun'
import { fileURLToPath, URL } from 'node:url'
import { hiddenElectron } from '../../scripts/fixtures/offscreen.mjs'

test('agent screenshots leave the page on screen at its full size', async () => {
  const { result, seen } = await hiddenElectron('browser-capture', 'browser-capture-main.mjs', async (outdir) => {
    const built = await build({
      entrypoints: [fileURLToPath(new URL('./browserControl.ts', import.meta.url))],
      target: 'node',
      format: 'esm',
      external: ['electron'],
      outdir,
      naming: '[name].mjs',
    })
    expect(built.logs).toEqual([])
  }, { timeout: 24_000 })
  expect(seen).toBe(false)
  expect(result).toEqual({
    overlapped: [600, 400],
    stalled: [600, 400],
    clips: {
      whole: { width: 1200, height: 800, first: 'blue', last: 'red' },
      scaled: { width: 200, height: 100, first: 'magenta', last: 'magenta' },
      zoomed: { width: 500, height: 250, first: 'magenta', last: 'magenta' },
      partlyVisible: { width: 200, height: 200, first: 'blue', last: 'red' },
      outside: 'The clip is outside the visible page. Scroll it into view first; clip coordinates are relative to the document.',
      beyond: 'captureBeyondViewport would resize the page on screen. Scroll and capture what is visible instead.',
    },
  })
}, 25_000)
