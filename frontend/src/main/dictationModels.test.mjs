import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_TINYASR_PACK_ID, TINYASR_PACKS, TINYASR_VAD_ASSET } from '../shared/tinyasrCatalog'
import { DictationModelManager } from './dictationModels'

test('TinyASR catalog pins unique packs with valid SHA-256 checksums', () => {
  expect(TINYASR_PACKS.length).toBe(38)
  expect(TINYASR_PACKS.some((pack) => pack.id === DEFAULT_TINYASR_PACK_ID && pack.defaultLang === 'en')).toBe(true)
  expect(TINYASR_VAD_ASSET.sha256).toMatch(/^[0-9a-f]{64}$/)
  const ids = new Set()
  for (const pack of TINYASR_PACKS) {
    expect(ids.has(pack.id)).toBe(false)
    ids.add(pack.id)
    expect(pack.asset.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(pack.asset.bytes).toBeGreaterThan(1_000_000)
    expect(pack.languages.includes(pack.defaultLang)).toBe(true)
  }
})

test('DictationModelManager persists selection, removes packs, and rejects uncached select', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaz-tinyasr-mgr-'))
  try {
    const manager = new DictationModelManager(dir)
    expect(manager.getState().selectedPackId).toBe(DEFAULT_TINYASR_PACK_ID)
    expect(manager.getState().installedPackIds).toEqual([])
    expect(() => manager.selectPack('fr-de')).toThrow('Download')

    writeFileSync(join(dir, 'silero_vad.onnx'), 'vad')
    writeFileSync(join(dir, 'en-es-it-pt.tzf'), 'en')
    writeFileSync(join(dir, 'fr-de.tzf'), 'fr')

    const selected = manager.selectPack('fr-de', 'de')
    expect(selected.selectedPackId).toBe('fr-de')
    expect(selected.selectedLang).toBe('de')
    expect(selected.installedPackIds).toContain('en-es-it-pt')
    expect(selected.installedPackIds).toContain('fr-de')

    const reloaded = new DictationModelManager(dir)
    expect(reloaded.getState().selectedPackId).toBe('fr-de')
    expect(reloaded.getState().selectedLang).toBe('de')

    const afterRemove = reloaded.removePack('fr-de')
    expect(afterRemove.installedPackIds).not.toContain('fr-de')
    expect(afterRemove.selectedPackId).toBe('en-es-it-pt')
    expect(afterRemove.selectedLang).toBe('en')
    // Keep dummy hash usage clear.
    expect(createHash('sha256').update('ok').digest('hex').length).toBe(64)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
