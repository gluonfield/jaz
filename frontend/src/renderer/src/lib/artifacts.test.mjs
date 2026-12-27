import { expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hiddenElectron } from '../../../../scripts/fixtures/offscreen.mjs'
import { buildArtifactCSP, buildArtifactDocument, forwardCanvasWheel } from './artifactDocument'
import { artifactErrorForDisplay, artifactFrameHeight, canOpenFrameLink, createHeightThrottle, parseArtifactToolArgs, readHTMLFile, resolvePluginAssetRelpath, sanitizeAssetOrigin } from './artifacts'
import bridgeScript from '../../../../../protocol/artifacthost/bridge.js?raw'
import scrollbarCSS from '../../../../../protocol/artifacthost/scrollbars.css?raw'
import scrollbarScript from '../../../../../protocol/artifacthost/scrollbars.js?raw'
import tokensCSS from '../../../../../protocol/artifacthost/tokens.css?raw'
import widgetCSS from '../../../../../protocol/artifacthost/widget.css?raw'

const hostTokens = tokensCSS + scrollbarCSS
const hostBridge = bridgeScript + scrollbarScript

test('the widget host respects compact controls and keeps bare buttons usable', async () => {
  const code = `<style>.tick, #check { width:20px; height:20px; padding:0 }</style>
    <button class="tick" aria-label="Done"></button>
    <button style="width:24px;height:24px;padding:0" aria-label="Add"><svg width="12" height="12"></svg></button>
    <button id="check" aria-label="Done"></button>
    <button>Continue</button>
    <button class="action" style="color: red">Continue</button>`
  const html = buildArtifactDocument({ title: 'Checklist', code, loadingMessages: [] }, '')
  const { seen, result } = await hiddenElectron('widget-controls', 'offscreen-main.mjs', async (output) => {
    await writeFile(join(output, 'renderer.js'), `
      window.scenario = async () => {
        const frame = document.createElement('iframe')
        frame.srcdoc = ${JSON.stringify(html)}
        const loaded = new Promise(resolve => frame.onload = resolve)
        document.body.append(frame)
        await loaded
        return Array.from(frame.contentDocument.querySelectorAll('button'), b => [b.offsetWidth, b.offsetHeight])
      }
    `)
  }, { timeout: 45_000 })
  expect(seen).toBe(false)
  expect(result.slice(0, 3)).toEqual([[20, 20], [24, 24], [20, 20]])
  expect(result[3][1]).toBeGreaterThanOrEqual(40)
  expect(result[4]).toEqual(result[3])
}, 60_000)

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

test('HTML classification follows leading whitespace across a split UTF-8 character', async () => {
  const spaces = '\ufeff' + ' '.repeat(4092) + '\u3000\n'
  expect((await readHTMLFile(new Blob([spaces]))).kind).toBe('blank')
  expect((await readHTMLFile(new Blob([spaces, '<!doctype html>']))).kind).toBe('page')
  expect((await readHTMLFile(new Blob([' '.repeat(4095), '<html>']))).kind).toBe('page')
  expect(await readHTMLFile(new Blob([spaces, '\0binary']))).toBeNull()
  const file = await readHTMLFile(new Blob([spaces, '<p>Content</p>']))
  expect(file.kind).toBe('fragment')
  expect(await file.blob.text()).toBe(spaces.slice(1) + '<p>Content</p>')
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

test('artifactFrameHeight caps runaway heights and ignores teardown collapses and non-finite inputs', () => {
  expect(artifactFrameHeight(0)).toBeNull()
  expect(artifactFrameHeight(8)).toBeNull()
  expect(artifactFrameHeight(-20)).toBeNull()
  expect(artifactFrameHeight(Number.NaN)).toBeNull()
  expect(artifactFrameHeight(Number.POSITIVE_INFINITY)).toBeNull()
  expect(artifactFrameHeight(9)).toBe(180)
  expect(artifactFrameHeight(9, 5000, 200)).toBe(200)
  expect(artifactFrameHeight(224.2)).toBe(225)
  expect(artifactFrameHeight(9000)).toBe(5000)
  expect(artifactFrameHeight(9000, 1200)).toBe(1200)
})

test('artifact host bridge observes document.body, suppresses pre-load shrinks, ignores collapses and dedupes heights', () => {
  const posted = []
  const observed = []
  const listeners = { window: new Map(), document: new Map() }
  const on = (bucket, type, fn) => {
    const list = bucket.get(type) ?? []
    list.push(fn)
    bucket.set(type, list)
  }
  const emit = (bucket, type, event = {}) => {
    for (const fn of [...(bucket.get(type) ?? [])]) fn(event)
  }
  let bodyHeight = 140
  let readyState = 'interactive'
  let resizeCallback = null
  const body = {
    get scrollHeight() { return 280 },
    getBoundingClientRect: () => ({ top: 0, height: bodyHeight, bottom: bodyHeight }),
  }
  const docEl = {
    get offsetHeight() { return 280 },
  }
  const win = {
    name: '',
    innerHeight: 280,
    scrollY: 0,
    addEventListener: (type, fn) => on(listeners.window, type, fn),
  }
  const doc = {
    get readyState() { return readyState },
    body,
    documentElement: docEl,
    currentScript: null,
    addEventListener: (type, fn) => on(listeners.document, type, fn),
  }
  const styles = new Map([
    [docEl, { borderTopWidth: '2px', borderBottomWidth: '4px', paddingTop: '0px', paddingBottom: '0px' }],
    [body, { marginBottom: '0px' }],
  ])
  class FakeResizeObserver {
    constructor(cb) { resizeCallback = cb }
    observe(target) { observed.push(target) }
  }
  const run = new Function('window', 'document', 'parent', 'getComputedStyle', 'ResizeObserver', 'requestAnimationFrame', bridgeScript)
  run(
    win,
    doc,
    { postMessage: (msg) => posted.push(msg) },
    (el) => styles.get(el) ?? { borderTopWidth: '0px', borderBottomWidth: '0px', paddingTop: '0px', paddingBottom: '0px', marginBottom: '0px' },
    FakeResizeObserver,
    (cb) => cb(),
  )
  expect(observed).toEqual([body])
  // Before load, shrinks below innerHeight (146 < 280) must be suppressed.
  expect(posted).toEqual([])
  // Growth above innerHeight during hydration still posts immediately (420 + 6 root borders = 426).
  bodyHeight = 420
  resizeCallback()
  expect(posted).toEqual([{ type: 'jaz:artifact-height', height: 426 }])
  // Duplicate heights are deduped.
  resizeCallback()
  expect(posted).toHaveLength(1)
  // Teardown collapses <= 8px are ignored.
  bodyHeight = 2
  styles.set(docEl, { borderTopWidth: '0px', borderBottomWidth: '0px', paddingTop: '0px', paddingBottom: '0px' })
  resizeCallback()
  expect(posted).toHaveLength(1)
  // After load completes, shrinks below innerHeight post cleanly.
  readyState = 'complete'
  bodyHeight = 210
  emit(listeners.window, 'load')
  expect(posted).toEqual([
    { type: 'jaz:artifact-height', height: 426 },
    { type: 'jaz:artifact-height', height: 210 },
  ])
})

test('createHeightThrottle throttles oscillations, cancels bounces, dedupes, caps and ignores collapses', () => {
  let clock = 1000
  let nextId = 1
  const timers = new Map()
  const applied = []
  const throttle = createHeightThrottle((height) => applied.push(height), {
    initial: 280,
    intervalMs: 180,
    now: () => clock,
    schedule: (fn, ms) => {
      const id = nextId++
      timers.set(id, { at: clock + ms, fn })
      return id
    },
    cancel: (id) => timers.delete(id),
  })
  const advance = (ms) => {
    clock += ms
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= clock) {
        timers.delete(id)
        entry.fn()
      }
    }
  }
  throttle.push(280)
  expect(applied).toEqual([])
  throttle.push(364)
  expect(applied).toEqual([364])
  // Duplicate and teardown collapse are ignored.
  throttle.push(364)
  throttle.push(4)
  expect(applied).toEqual([364])
  // Rapid bounce back to current height cancels pending timer with zero updates.
  advance(20)
  throttle.push(180)
  advance(20)
  throttle.push(364)
  advance(200)
  expect(applied).toEqual([364])
  // Burst of distinct heights emits once on leading edge and once with final settled value after throttle interval.
  throttle.push(400)
  expect(applied).toEqual([364, 400])
  advance(30)
  throttle.push(450)
  advance(30)
  throttle.push(9999)
  expect(applied).toEqual([364, 400])
  advance(120)
  expect(applied).toEqual([364, 400, 5000])
  // Dispose cancels pending trailing flush.
  advance(20)
  throttle.push(320)
  throttle.dispose()
  advance(500)
  expect(applied).toEqual([364, 400, 5000])
})

test('canOpenFrameLink requires user activation and focus on the posting iframe', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const restore = (name, descriptor) => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete globalThis[name]
  }
  const frame = {}
  const other = {}
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { userActivation: { isActive: false } } })
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { activeElement: frame } })
    expect(canOpenFrameLink(frame)).toBe(false)

    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { userActivation: { isActive: true } } })
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { activeElement: other } })
    expect(canOpenFrameLink(frame)).toBe(false)

    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { activeElement: frame } })
    expect(canOpenFrameLink(frame)).toBe(true)
    expect(canOpenFrameLink(null)).toBe(false)
  } finally {
    restore('navigator', originalNavigator)
    restore('document', originalDocument)
  }
})
