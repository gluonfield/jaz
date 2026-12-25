import { expect, test } from 'bun:test'
import { buildArtifactCSP, buildArtifactDocument, forwardCanvasWheel } from './artifactDocument'
import { artifactErrorForDisplay, parseArtifactToolArgs, resolvePluginAssetRelpath, sanitizeAssetOrigin } from './artifacts'
import bridgeScript from '../../../../../protocol/artifacthost/bridge.js?raw'
import scrollbarCSS from '../../../../../protocol/artifacthost/scrollbars.css?raw'
import scrollbarScript from '../../../../../protocol/artifacthost/scrollbars.js?raw'
import tokensCSS from '../../../../../protocol/artifacthost/tokens.css?raw'
import widgetCSS from '../../../../../protocol/artifacthost/widget.css?raw'

const hostTokens = tokensCSS + scrollbarCSS
const hostBridge = bridgeScript + scrollbarScript

test('a streaming show_widget call renders from html, and from widget_code in older transcripts', () => {
  const shown = { title: 'Clock', code: '<svg></svg>', loadingMessages: ['Winding'] }
  expect(parseArtifactToolArgs(JSON.stringify({ title: ' Clock ', html: '<svg></svg>', loading_messages: ['Winding'] }))).toEqual(shown)
  expect(parseArtifactToolArgs(JSON.stringify({ title: 'Clock', widget_code: '<svg></svg>', loading_messages: ['Winding'] }))).toEqual(shown)
  expect(parseArtifactToolArgs(JSON.stringify({ title: 'Clock' }))).toBeNull()
})

test('artifact iframe layout warnings stay internal while real errors remain visible', () => {
  expect(artifactErrorForDisplay('ResizeObserver loop completed with undelivered notifications.')).toBeUndefined()
  expect(artifactErrorForDisplay('ReferenceError: missingValue is not defined')).toBe('ReferenceError: missingValue is not defined')
})

test("a widget gets the theme tokens, widget styles and bridge, and a whole page only the tokens and bridge, under its own styles", () => {
  const theme = ':root{color-scheme:light;--color-ink:#111;}'
  const widget = buildArtifactDocument({ title: 'form', code: '<input type="range"><button>Go</button>', loadingMessages: [] }, theme)
  const page = buildArtifactDocument({ title: 'page', code: '<!doctype html><html><head><style>button{color:red}</style></head><body><button>Go</button></body></html>', loadingMessages: [] }, theme)
  expect(widget).toContain(`<style>${theme}${hostTokens}${widgetCSS}</style><script>${hostBridge}`)
  expect(page).toContain(`<style>${theme}${hostTokens}</style><script>${hostBridge}`)
  expect(page).not.toContain(widgetCSS)
  expect(page.indexOf(hostTokens)).toBeLessThan(page.indexOf('button{color:red}'))
})

test('a canvas card starts with its saved data, which cannot close the script that carries it', () => {
  const html = buildArtifactDocument({ title: 'card', code: '<p>card</p>', loadingMessages: [] }, '', { canvas: true, data: { note: '</script><b>\u2028' } })
  expect(html).toContain('window.data = {"note":"\\u003c/script>\\u003cb>\\u2028"}')
  expect(html.match(/<\/script>/g)).toHaveLength(1)
  expect(buildArtifactDocument({ title: 'card', code: '<p>card</p>', loadingMessages: [] }, '', { canvas: true })).toContain('window.data = null')
  expect(buildArtifactDocument({ title: 'card', code: '<p>card</p>', loadingMessages: [] }, '')).not.toContain('saveData')
})

test("a plugin's view starts with its data and is not treated as a canvas card", () => {
  const html = buildArtifactDocument({ title: 'status', code: '<p>status</p>', loadingMessages: [] }, '', { data: { points: 12 } })
  expect(html).toContain('window.data = {"points":12}')
  expect(html).toContain('window.onData')
  expect(html).toContain("window.agentState = 'idle'")
  expect(buildArtifactDocument({ title: 'status', code: '<p>status</p>', loadingMessages: [] }, '', { data: {}, agentState: 'asking' })).toContain("window.agentState = 'asking'")
  expect(html).not.toContain('jaz:canvas-wheel')
})

test("a plugin's view gets what it saved for the thread only where a save is kept", () => {
  const input = { title: 'status', code: '<p>status</p>', loadingMessages: [] }
  const html = buildArtifactDocument(input, '', { data: {}, viewState: { answers: [[3, '</script>']] } })
  expect(html).toContain('window.viewState = {"answers":[[3,"\\u003c/script>"]]}')
  expect(html.match(/<\/script>/g)).toHaveLength(1)
  expect(buildArtifactDocument(input, '', { data: {}, viewState: null })).toContain('window.viewState = null')
  expect(buildArtifactDocument(input, '', { data: {} })).not.toContain('setViewState')
})

test('host CSP is always prepended even when plugin HTML mentions content-security-policy', () => {
  const html = buildArtifactDocument(
    {
      title: 'spoof',
      code: '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>hi</body></html>',
      loadingMessages: [],
    },
    '',
  )
  const hostMeta = `<meta http-equiv="Content-Security-Policy" content="${buildArtifactCSP(false)}">`
  expect(html).toContain(hostMeta)
  expect(html.indexOf(hostMeta)).toBeLessThan(html.indexOf('default-src *'))
  expect(html).not.toContain('worker-src blob:')
  expect(html).not.toContain("'wasm-unsafe-eval'")

  // Sneaky script or HTML comment before <head> cannot run ahead of host CSP.
  const sneaky = buildArtifactDocument(
    {
      title: 'sneaky',
      code: '<!doctype html><html><script>fetch("https://evil.example")</script><head></head><body>x</body></html>',
      loadingMessages: [],
    },
    '',
  )
  expect(sneaky.indexOf(hostMeta)).toBeGreaterThan(-1)
  expect(sneaky.indexOf(hostMeta)).toBeLessThan(sneaky.indexOf('https://evil.example'))

  const commentedHead = buildArtifactDocument(
    {
      title: 'commented',
      code: '<!doctype html><html><!-- <head> --><script>evil()</script><head></head></html>',
      loadingMessages: [],
    },
    '',
  )
  expect(commentedHead.indexOf(hostMeta)).toBeGreaterThan(-1)
  expect(commentedHead.indexOf(hostMeta)).toBeLessThan(commentedHead.indexOf('evil()'))
})

test('plugin view CSP adds active asset origin, worker-src blob:, wasm-unsafe-eval, and resolveAsset bridge strictly for plugin views', () => {
  const pluginHTML = buildArtifactDocument(
    { title: 'viewer', code: '<!doctype html><html><head></head><body><canvas></canvas></body></html>', loadingMessages: [] },
    '',
    { data: {}, pluginView: true, assetOrigin: 'https://storage.googleapis.com/some/path', resolveAsset: true },
  )
  expect(pluginHTML).toContain("script-src 'unsafe-inline' 'wasm-unsafe-eval'")
  expect(pluginHTML).toContain('worker-src blob:')
  expect(pluginHTML).toContain('connect-src https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com https://storage.googleapis.com')
  expect(pluginHTML).toContain('img-src data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://fonts.gstatic.com https://fonts.googleapis.com https://storage.googleapis.com')
  expect(pluginHTML).toContain('media-src data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://storage.googleapis.com')
  expect(pluginHTML).toContain('jaz:artifact-resolve-asset')
  expect(pluginHTML).toContain('window.jaz = Object.assign(window.jaz || {}, { resolveAsset })')

  expect(sanitizeAssetOrigin('jaz-local://backend/v1/sessions/s1/assets/a.glb')).toBe('jaz-local://backend')
  expect(sanitizeAssetOrigin('http://127.0.0.1:5299/v1/sessions/s1/assets/a.glb')).toBe('http://127.0.0.1:5299')
  expect(sanitizeAssetOrigin('http://evil.example')).toBe('')
  expect(sanitizeAssetOrigin('javascript:alert(1)')).toBe('')

  const inlineHTML = buildArtifactDocument({ title: 'chart', code: '<p>chart</p>', loadingMessages: [] }, '')
  expect(inlineHTML).not.toContain('worker-src blob:')
  expect(inlineHTML).not.toContain("'wasm-unsafe-eval'")
  expect(inlineHTML).not.toContain('jaz:artifact-resolve-asset')
})

test('resolvePluginAssetRelpath resolves relative to view.file and blocks workspace escapes', () => {
  expect(resolvePluginAssetRelpath('outputs/assembly.glb', 'status.json')).toBe('outputs/assembly.glb')
  expect(resolvePluginAssetRelpath('assembly.glb', 'runs/scene.json')).toBe('runs/assembly.glb')
  expect(resolvePluginAssetRelpath('./meshes/part.glb', 'runs/scene.json')).toBe('runs/meshes/part.glb')
  expect(resolvePluginAssetRelpath('../outputs/assembly.glb', 'runs/scene.json')).toBe('outputs/assembly.glb')

  for (const bad of ['', '   ', '.', '..', '../secret.txt', '/etc/passwd', 'file:///etc/passwd', 'https://example.com/a.glb', 'a\\b.glb', 'a.glb?x=1', 'a.glb#frag', 'outputs/', 'outputs//a.glb']) {
    expect(() => resolvePluginAssetRelpath(bad, 'status.json')).toThrow()
  }
  expect(() => resolvePluginAssetRelpath('../../etc/passwd', 'runs/scene.json')).toThrow()
  expect(() => resolvePluginAssetRelpath('a.glb', '../evil/scene.json')).toThrow()
})

test('page layout agrees with public shares across export comments, omitted tags and SVG doctypes', () => {
  const render = (code) => buildArtifactDocument({ title: 'Export', code, loadingMessages: [] }, '')
  for (const prefix of ['\ufeff<!-- saved -->\n<!DOCTYPE html>', '<head>', '<body class="export">']) {
    expect(render(prefix + '<button>Save</button>').includes(widgetCSS)).toBe(false)
  }
  for (const prefix of ['<!DOCTYPE svg>', '<html-view>', '<!-- diagram -->']) {
    expect(render(prefix + '<svg></svg>').includes(widgetCSS)).toBe(true)
  }
})

test('the host policy is outside quoted page attributes and precedes authored scripts', async () => {
  const code = '<html data-question="2 > 1"><head><script>document.title="Page"</script></head></html>'
  const html = buildArtifactDocument({ title: 'Page', code, loadingMessages: [] }, '')
  const seen = []
  await new globalThis.HTMLRewriter()
    .on('meta[http-equiv="Content-Security-Policy"]', { element: (tag) => { seen.push(tag.getAttribute('content')) } })
    .on('script', { element: () => { seen.push('script') } })
    .transform(new Response(html)).text()
  expect(seen).toEqual([buildArtifactCSP(), 'script', 'script'])
  expect(html).toContain('data-question="2 > 1"')
})

test('canvas markdown widgets forward wheel gestures without fixed-box scaling and map coordinates safely', () => {
  const embedded = buildArtifactDocument({ title: 'Diagram', code: '<svg viewBox="0 0 720 225"></svg>', loadingMessages: [] }, '', { forwardWheel: true })
  expect(embedded).toContain('jaz:canvas-wheel')
  expect(embedded).not.toContain('transform-origin:top left')
  const plain = buildArtifactDocument({ title: 'Diagram', code: '<svg viewBox="0 0 720 225"></svg>', loadingMessages: [] }, '')
  expect(plain).not.toContain('jaz:canvas-wheel')

  const dispatched = []
  const OriginalWheelEvent = globalThis.WheelEvent
  globalThis.WheelEvent = class FakeWheelEvent {
    constructor(type, init) {
      this.type = type
      this.init = init
    }
  }
  try {
    const zeroFrame = {
      clientWidth: 0,
      clientHeight: 200,
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 100, height: 200 }),
      dispatchEvent: (event) => dispatched.push(event),
    }
    forwardCanvasWheel(zeroFrame, { clientX: 50, clientY: 100, deltaX: 0, deltaY: -30, deltaMode: 0, ctrlKey: true, shiftKey: false })
    expect(dispatched).toHaveLength(0)

    const scaledFrame = {
      clientWidth: 400,
      clientHeight: 200,
      getBoundingClientRect: () => ({ x: 100, y: 50, width: 200, height: 100 }),
      dispatchEvent: (event) => dispatched.push(event),
    }
    for (const invalid of [null, undefined, 'wheel', { clientX: Number.NaN, clientY: 0, deltaX: 0, deltaY: 1, deltaMode: 0, ctrlKey: false, shiftKey: false }, { clientX: 1, clientY: 1, deltaX: 0, deltaY: 1, deltaMode: 0, ctrlKey: 'yes', shiftKey: false }]) {
      forwardCanvasWheel(scaledFrame, invalid)
    }
    expect(dispatched).toHaveLength(0)

    forwardCanvasWheel(scaledFrame, { clientX: 80, clientY: 40, deltaX: 0, deltaY: -30, deltaMode: 0, ctrlKey: true, shiftKey: false })
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0].init.clientX).toBe(140)
    expect(dispatched[0].init.clientY).toBe(70)
    expect(dispatched[0].init.ctrlKey).toBe(true)
  } finally {
    globalThis.WheelEvent = OriginalWheelEvent
  }
})

test('the reader follows relative files inside the page directory only', async () => {
  const { resolvePageLink } = await import('@shared/fileReader')
  const page = '/work/docs/page.html'
  expect(resolvePageLink('data/part%201.pdf#page=2', page)).toEqual({ path: '/work/docs/data/part 1.pdf', location: { page: 2 } })
  for (const link of ['file:///work/doc.md', '/work/doc.md', 'C:\\doc.md', '//host/share/x.md', '../x.md', '%2e%2e/x.md', 'https://example.org/a.pdf', 'data:text/plain,a.md']) {
    expect(resolvePageLink(link, page)).toBeNull()
  }
})
