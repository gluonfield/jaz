import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync, createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { createGunzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { createReadStream } from 'node:fs'
import type { DictationModelsState } from '../shared/dictation'
import {
  DEFAULT_TINYASR_LANG,
  DEFAULT_TINYASR_PACK_ID,
  TINYASR_BASE_URL,
  TINYASR_PACKS,
  TINYASR_VAD_ASSET,
  findTinyASRPack,
  type TinyASRAsset,
} from '../shared/tinyasrCatalog'

interface PersistedSelection {
  selectedPackId: string
  selectedLang: string
}

export class DictationModelManager {
  private readonly dir: string
  private readonly statePath: string
  private readonly listeners = new Set<(state: DictationModelsState) => void>()
  private selection: PersistedSelection
  private downloadingPackId: string | null = null
  private downloadProgress = 0
  private lastError: string | null = null
  private inflight: Promise<void> | null = null

  constructor(baseDir: string) {
    this.dir = baseDir
    this.statePath = join(baseDir, 'selection.json')
    this.selection = this.loadSelection()
  }

  private loadSelection(): PersistedSelection {
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedSelection>
      const pack = parsed.selectedPackId ? findTinyASRPack(parsed.selectedPackId) : undefined
      if (pack) {
        const lang = parsed.selectedLang && pack.languages.includes(parsed.selectedLang)
          ? parsed.selectedLang
          : pack.defaultLang
        return { selectedPackId: pack.id, selectedLang: lang }
      }
    } catch {
      // Missing or invalid file falls back to default English pack.
    }
    return { selectedPackId: DEFAULT_TINYASR_PACK_ID, selectedLang: DEFAULT_TINYASR_LANG }
  }

  private saveSelection() {
    mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.statePath}.tmp`
    writeFileSync(tmp, JSON.stringify(this.selection, null, 2))
    renameSync(tmp, this.statePath)
  }

  private emit() {
    const snapshot = this.getState()
    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }

  subscribe(listener: (state: DictationModelsState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  assetPath(asset: TinyASRAsset): string {
    return join(this.dir, asset.filename)
  }

  getState(): DictationModelsState {
    const installedPackIds = TINYASR_PACKS
      .filter((pack) => existsSync(this.assetPath(pack.asset)))
      .map((pack) => pack.id)
    return {
      selectedPackId: this.selection.selectedPackId,
      selectedLang: this.selection.selectedLang,
      installedPackIds,
      vadInstalled: existsSync(this.assetPath(TINYASR_VAD_ASSET)),
      downloadingPackId: this.downloadingPackId,
      downloadProgress: this.downloadProgress,
      error: this.lastError,
    }
  }

  selectedPaths(): { modelPath: string; vadPath: string; lang: string; packId: string; ready: boolean } {
    const pack = findTinyASRPack(this.selection.selectedPackId) ?? TINYASR_PACKS[0]
    const modelPath = this.assetPath(pack.asset)
    const vadPath = this.assetPath(TINYASR_VAD_ASSET)
    return {
      modelPath,
      vadPath,
      lang: pack.languages.includes(this.selection.selectedLang) ? this.selection.selectedLang : pack.defaultLang,
      packId: pack.id,
      ready: existsSync(modelPath) && existsSync(vadPath),
    }
  }

  async ensureSelectedReady(onDownloading?: () => void): Promise<{ modelPath: string; vadPath: string; lang: string }> {
    const current = this.selectedPaths()
    if (current.ready) {
      return current
    }
    onDownloading?.()
    await this.downloadPack(current.packId)
    const ready = this.selectedPaths()
    if (!ready.ready) {
      throw new Error(this.lastError ?? 'Speech model could not be prepared.')
    }
    return ready
  }

  async downloadPack(packId: string): Promise<DictationModelsState> {
    const pack = findTinyASRPack(packId)
    if (!pack) {
      throw new Error(`Unknown transcription pack: ${packId}`)
    }
    if (this.inflight) {
      await this.inflight
      if (existsSync(this.assetPath(pack.asset)) && existsSync(this.assetPath(TINYASR_VAD_ASSET))) {
        return this.getState()
      }
    }
    const task = this.performDownload(pack.id, pack.asset)
    this.inflight = task
    try {
      await task
    } finally {
      if (this.inflight === task) {
        this.inflight = null
      }
    }
    return this.getState()
  }

  private async performDownload(packId: string, packAsset: TinyASRAsset): Promise<void> {
    mkdirSync(this.dir, { recursive: true })
    this.downloadingPackId = packId
    this.downloadProgress = 0
    this.lastError = null
    this.emit()

    const assets: TinyASRAsset[] = []
    if (!existsSync(this.assetPath(TINYASR_VAD_ASSET))) {
      assets.push(TINYASR_VAD_ASSET)
    }
    if (!existsSync(this.assetPath(packAsset))) {
      assets.push(packAsset)
    }
    const totalBytes = assets.reduce((sum, item) => sum + item.bytes, 0) || 1
    let completedBytes = 0

    try {
      for (const asset of assets) {
        await this.downloadAndVerify(asset, (received) => {
          this.downloadProgress = Math.min(0.99, (completedBytes + received) / totalBytes)
          this.emit()
        })
        completedBytes += asset.bytes
      }
      this.downloadProgress = 1
      this.downloadingPackId = null
      this.lastError = null
      this.emit()
    } catch (error) {
      this.downloadingPackId = null
      this.downloadProgress = 0
      this.lastError = error instanceof Error ? error.message : 'Download failed.'
      this.emit()
      throw error
    }
  }

  private readonly maxBytesSlack = 65_536

  private async downloadAndVerify(asset: TinyASRAsset, onProgress: (received: number) => void): Promise<void> {
    const gzTemp = join(this.dir, `.${asset.filename}.gz.tmp`)
    const outTemp = join(this.dir, `.${asset.filename}.tmp`)
    const finalPath = this.assetPath(asset)
    rmSync(gzTemp, { force: true })
    rmSync(outTemp, { force: true })

    try {
      const response = await fetch(`${TINYASR_BASE_URL}/${asset.path}`, {
        headers: { 'User-Agent': 'JazDesktop/TinyASR' },
      })
      if (!response.ok || !response.body) {
        throw new Error(`Failed to download ${asset.filename} (HTTP ${response.status}).`)
      }
      const hash = createHash('sha256')
      const out = createWriteStream(gzTemp)
      let received = 0
      const maxAllowed = asset.bytes + this.maxBytesSlack
      const reader = response.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          received += value.byteLength
          if (received > maxAllowed) {
            await reader.cancel()
            throw new Error(`Downloaded ${asset.filename} exceeded expected size.`)
          }
          hash.update(value)
          if (!out.write(value)) {
            await new Promise<void>((resolve) => out.once('drain', resolve))
          }
          onProgress(received)
        }
      } finally {
        out.end()
        await new Promise<void>((resolve, reject) => {
          out.once('finish', resolve)
          out.once('error', reject)
        })
      }
      const digest = hash.digest('hex')
      if (digest !== asset.sha256) {
        throw new Error(`Checksum mismatch for ${asset.filename}.`)
      }
      await pipeline(createReadStream(gzTemp), createGunzip(), createWriteStream(outTemp))
      renameSync(outTemp, finalPath)
    } finally {
      rmSync(gzTemp, { force: true })
      rmSync(outTemp, { force: true })
    }
  }

  removePack(packId: string): DictationModelsState {
    const pack = findTinyASRPack(packId)
    if (!pack) {
      throw new Error(`Unknown transcription pack: ${packId}`)
    }
    if (this.downloadingPackId === packId) {
      throw new Error(`Cannot remove ${pack.label} while it is downloading.`)
    }
    rmSync(this.assetPath(pack.asset), { force: true })
    if (this.selection.selectedPackId === packId) {
      const remaining = TINYASR_PACKS.find((item) => existsSync(this.assetPath(item.asset)))
      this.selection = remaining
        ? { selectedPackId: remaining.id, selectedLang: remaining.defaultLang }
        : { selectedPackId: DEFAULT_TINYASR_PACK_ID, selectedLang: DEFAULT_TINYASR_LANG }
      this.saveSelection()
    }
    this.lastError = null
    this.emit()
    return this.getState()
  }

  selectPack(packId: string, lang?: string): DictationModelsState {
    const pack = findTinyASRPack(packId)
    if (!pack) {
      throw new Error(`Unknown transcription pack: ${packId}`)
    }
    if (!existsSync(this.assetPath(pack.asset))) {
      throw new Error(`Download ${pack.label} before selecting it.`)
    }
    const nextLang = lang && pack.languages.includes(lang) ? lang : pack.defaultLang
    this.selection = { selectedPackId: pack.id, selectedLang: nextLang }
    this.saveSelection()
    this.lastError = null
    this.emit()
    return this.getState()
  }
}
