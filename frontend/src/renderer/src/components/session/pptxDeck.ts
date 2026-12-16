import { buildPresentation, parseZip, RECOMMENDED_ZIP_LIMITS, type PresentationData } from '@gluonfield/pptx-renderer/source'
import JSZip from 'jszip'

export const zipLimits = {
  ...RECOMMENDED_ZIP_LIMITS,
  maxEntryUncompressedBytes: 64 * 1024 * 1024,
  maxConcurrency: 4,
}

export type Deck = { model: PresentationData; notes: string[]; version: string }

const slideSteps: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }

export function steppedSlide(key: string, current: number, count: number) {
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  const step = slideSteps[key]
  return step === undefined ? undefined : Math.max(0, Math.min(count - 1, current + step))
}

export async function readDeck(bytes: ArrayBuffer, signal: AbortSignal) {
  const files = await parseZip(bytes, zipLimits)
  signal.throwIfAborted()
  const model = buildPresentation(files, { lazySlides: true })
  if (!model.slides.length || !(model.width > 0 && model.height > 0)) throw new Error('No slides to display.')
  return { model, notes: await speakerNotes(bytes, model) }
}

// The renderer skips notes. parseZip has already inflated and bounded every
// entry, so reading the notes parts again stays within its limits.
async function speakerNotes(bytes: ArrayBuffer, model: PresentationData) {
  const zip = await JSZip.loadAsync(bytes)
  return Promise.all(model.slides.map(async ({ rels, slidePath }) => {
    const rel = [...rels.values()].find(({ type }) => type.endsWith('/notesSlide'))
    const file = rel && zip.file(decodeURIComponent(new URL(rel.target, `file:///${slidePath}`).pathname.slice(1)))
    if (!file) return ''
    const notes = new DOMParser().parseFromString(await file.async('string'), 'application/xml')
    const body = Array.from(notes.getElementsByTagNameNS('*', 'sp')).find(shape => shape.getElementsByTagNameNS('*', 'ph')[0]?.getAttribute('type') === 'body')
    return Array.from(body?.getElementsByTagNameNS('*', 'p') ?? [], paragraph => paragraph.textContent).join('\n').trim()
  }))
}
