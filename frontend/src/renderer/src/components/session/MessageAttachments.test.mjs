import { expect, test } from 'bun:test'
import { build, spawn } from 'bun'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { build as viteBuild } from 'vite'
import { viteSuffixes } from '../../../../../scripts/fixtures/vite-suffixes.mjs'
import { electron } from '../../../../../scripts/test-electron.mjs'

test('attached documents show as typed cards that open in the reader, in threads, Cloud threads, bot chats and the composer', async () => {
  const frontend = fileURLToPath(new URL('../../../../../', import.meta.url))
  const runs = join(frontend, '../runs/')
  const fixtures = join(frontend, 'scripts/fixtures/')
  await mkdir(runs, { recursive: true })
  const output = await mkdtemp(join(runs, 'attachment-cards-'))
  try {
    const built = await build({
      entrypoints: [join(fixtures, 'attachment-cards-renderer.tsx')],
      target: 'browser',
      outdir: output,
      naming: 'renderer.js',
      define: { 'import.meta.env': '{}' },
      // Messages and the composer reach code that uses Vite import suffixes.
      plugins: [viteSuffixes],
    })
    expect(built.logs).toEqual([])
    // Truncation, corners and hit areas follow the app's real styles.
    const styles = await viteBuild({
      configFile: false,
      root: frontend,
      logLevel: 'silent',
      plugins: [tailwindcss({ optimize: false })],
      build: { write: false, rollupOptions: { input: join(frontend, 'src/renderer/src/styles/globals.css') } },
    })
    const css = styles.output.find(({ fileName }) => fileName.endsWith('.css'))
    await writeFile(join(output, 'styles.css'), css.source)
    const child = spawn([electron, join(fixtures, 'offscreen-main.mjs'), output, join(fixtures, 'attachment-cards-driver.mjs')], {
      env: { ...process.env, TMPDIR: output },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, error: code ? stdout + stderr : '' }).toEqual({ code: 0, error: '' })
    const { seen, result } = JSON.parse(stdout)
    expect(seen).toBe(false)
    const { cards, layout, opened, removed } = result
    const typed = (surface) => Object.fromEntries(Object.entries(surface).map(([name, card]) => [name, card && { type: card.type, opens: card.opens }]))
    const long = 'JYSK_AI_Programme_Proposed_Adoption_Plan_for_2027_final.pdf'
    expect(typed(cards.thread)).toEqual({
      [long]: { type: 'PDF', opens: true },
      'Board deck.pptx': { type: 'PPTX', opens: true },
      'Forecast.xlsx': { type: 'XLSX', opens: true },
      'Legacy.xls': { type: 'XLS', opens: true },
      'export.csv': { type: 'CSV', opens: true },
      'Contract.docx': { type: 'DOCX', opens: true },
      'NOTES.md': { type: 'MD', opens: true },
      'archive.zip': { type: null, opens: false },
    })
    // A Cloud upload opens from its own run only.
    expect(typed(cards.cloud)).toEqual({
      'Q4 plan.xlsx': { type: 'XLSX', opens: true },
      'Elsewhere.pdf': { type: 'PDF', opens: false },
    })
    expect(typed(cards.bot)).toEqual({ 'Brief.docx': { type: 'DOCX', opens: true } })
    expect(typed(cards.composer)).toEqual({
      'Plan.pdf': { type: 'PDF', opens: true },
      'Slow.pdf': { type: 'Uploading', opens: false },
      'Broken.docx': { type: 'Failed', opens: false },
      'Budget.csv': { type: 'CSV', opens: true },
    })
    // Each kind of document wears its own colour; spreadsheets share one.
    const icon = (name) => cards.thread[name].icon
    const kinds = [long, 'Board deck.pptx', 'Forecast.xlsx', 'Contract.docx', 'NOTES.md'].map(icon)
    expect(new Set(kinds).size).toBe(5)
    expect(new Set(['Forecast.xlsx', 'Legacy.xls', 'export.csv'].map(icon))).toEqual(new Set([icon('Forecast.xlsx')]))
    expect(layout).toEqual({ width: 320, radius: 14, border: '1px', ellipsis: true, contained: true })
    expect(opened).toEqual([
      `thread:/srv/jaz/.jaz-attachments/thread-1/a1-${long}`,
      'thread:/srv/jaz/.jaz-attachments/thread-1/a2-Board deck.pptx',
      'thread:/srv/jaz/.jaz-attachments/thread-1/a4-Legacy.xls',
      'thread:/srv/jaz/.jaz-attachments/thread-1/a7-NOTES.md',
      'cloud:uploads/Q4 plan.xlsx',
      'bot:/srv/jaz/.jaz-attachments/bot-1/b1-Brief.docx',
      'composer:/srv/jaz/.jaz-attachments/thread-1/up1-Plan.pdf',
      'composer:/srv/jaz/.jaz-attachments/thread-1/up2-Budget.csv',
    ])
    expect(removed).toBeNull()
  } finally {
    await rm(output, { recursive: true, force: true })
  }
}, 30_000)
