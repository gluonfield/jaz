import { buildPresentation, parseZip, RECOMMENDED_ZIP_LIMITS, type PresentationData, type SlideData } from '@gluonfield/pptx-renderer/source'
import JSZip from 'jszip'

export const zipLimits = {
  ...RECOMMENDED_ZIP_LIMITS,
  maxEntryUncompressedBytes: 64 * 1024 * 1024,
  maxConcurrency: 4,
}

export type Deck = { model: PresentationData; notes: string[]; version: string }

export async function readDeck(bytes: ArrayBuffer, signal: AbortSignal) {
  const files = await parseZip(bytes, zipLimits)
  signal.throwIfAborted()
  const model = buildPresentation(files, { lazySlides: true })
  if (!model.slides.length || !(model.width > 0 && model.height > 0)) throw new Error('No slides to display.')
  const zip = await JSZip.loadAsync(bytes)
  const notes = await Promise.all(model.slides.map(slide => speakerNotes(zip, slide).catch(() => '')))
  return { model, notes }
}

// The renderer skips notes. parseZip has already held every entry to
// zipLimits, and JSZip fails an entry whose inflated size differs from the
// declared one. Notes are optional, so a broken part leaves only its slide
// without them.
async function speakerNotes(zip: JSZip, { rels, slidePath }: SlideData) {
  const rel = [...rels.values()].find(({ type }) => type.endsWith('/notesSlide'))
  const file = rel && zip.file(decodeURIComponent(new URL(rel.target, `file:///${slidePath}`).pathname.slice(1)))
  if (!file) return ''
  const notes = new DOMParser().parseFromString(await file.async('string'), 'application/xml')
  const body = Array.from(notes.getElementsByTagNameNS('*', 'sp')).find(shape => shape.getElementsByTagNameNS('*', 'ph')[0]?.getAttribute('type') === 'body')
  return Array.from(body?.getElementsByTagNameNS('*', 'p') ?? [], paragraph => paragraph.textContent).join('\n').trim()
}
