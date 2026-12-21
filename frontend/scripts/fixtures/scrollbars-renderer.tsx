import '../../../protocol/artifacthost/scrollbars.js'
import { buildArtifactDocument } from '@/lib/artifactDocument'

// A scroller holding a wide one, and a strip that hides its bar with a
// utility, wearing the app's styles and scrollbar script.
document.body.innerHTML = `
  <div id="outer" class="overflow-y-auto" style="height:200px;width:300px">
    <div id="inner" class="overflow-x-auto"><p style="width:900px">Wide</p></div>
    ${'<p>Row</p>'.repeat(40)}
  </div>
  <div id="strip" class="overflow-x-auto [scrollbar-width:none]" style="width:200px"><p style="width:900px">Strip</p></div>`
const outer = document.getElementById('outer')!
const inner = document.getElementById('inner')!
const strip = document.getElementById('strip')!
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const bars = () => ({
  outer: getComputedStyle(outer).scrollbarColor,
  inner: getComputedStyle(inner).scrollbarColor,
  width: getComputedStyle(outer).scrollbarWidth,
  strip: getComputedStyle(strip).scrollbarWidth,
})
async function until(check: () => boolean) {
  while (!check()) await frame()
  return bars()
}

// A whole-page artifact and a canvas card in same-origin frames, so their
// computed bars can be read from here.
async function artifact(canvas: boolean) {
  const code = `<!doctype html><html><body>${'<p>Line</p>'.repeat(60)}</body></html>`
  const page = document.createElement('iframe')
  page.srcdoc = buildArtifactDocument({ title: 'page', code, loadingMessages: [] }, '', { canvas })
  const loaded = new Promise((resolve) => page.addEventListener('load', resolve, { once: true }))
  document.body.append(page)
  await loaded
  const style = getComputedStyle(page.contentDocument!.documentElement)
  return { width: style.scrollbarWidth, color: style.scrollbarColor }
}

Object.assign(window, {
  bars,
  artifacts: async () => ({ page: await artifact(false), canvas: await artifact(true) }),
  centre: () => {
    const rect = outer.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  },
  wheeled: () => until(() => outer.scrollTop > 0 && outer.hasAttribute('data-scrolling')),
  settled: () => until(() => !outer.hasAttribute('data-scrolling')),
  scrollByApp: async () => {
    const from = outer.scrollTop
    outer.scrollTop += 40
    await frame()
    await frame()
    return { moved: outer.scrollTop > from, ...bars() }
  },
})
