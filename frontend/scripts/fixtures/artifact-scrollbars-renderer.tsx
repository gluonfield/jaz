import { buildArtifactDocument } from '@/lib/artifactDocument'

// A whole-page artifact and a canvas card in same-origin frames, so their
// computed bars can be read from here.
const code = `<!doctype html><html><body>${'<p>Line</p>'.repeat(60)}</body></html>`
async function bars(canvas: boolean) {
  const frame = document.createElement('iframe')
  frame.srcdoc = buildArtifactDocument({ title: 'page', code, loadingMessages: [] }, '', { canvas })
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }))
  document.body.append(frame)
  await loaded
  const style = getComputedStyle(frame.contentDocument!.documentElement)
  return { width: style.scrollbarWidth, color: style.scrollbarColor }
}

Object.assign(window, { scenario: async () => ({ page: await bars(false), canvas: await bars(true) }) })
