import bridgeScript from '../../../../../protocol/artifacthost/bridge.js?raw'
import scrollbarCSS from '../../../../../protocol/artifacthost/scrollbars.css?raw'
import scrollbarScript from '../../../../../protocol/artifacthost/scrollbars.js?raw'
import tokensCSS from '../../../../../protocol/artifacthost/tokens.css?raw'
import widgetCSS from '../../../../../protocol/artifacthost/widget.css?raw'
import { isFullHTMLDocument, sanitizeAssetOrigin, type AgentState, type ArtifactInput, type HTMLFile } from './artifacts'

// The sandboxed document an artifact runs in: the shared host stylesheet and
// bridge, the app's theme, the CSP, and each surface's own scripts.

// Joined as artifacthost.Tokens and artifacthost.Bridge join them.
const hostTokens = tokensCSS + scrollbarCSS
const hostBridge = bridgeScript + scrollbarScript

const ARTIFACT_CSP =
  "default-src 'none'; script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com; style-src 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; font-src data: https://fonts.gstatic.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; img-src data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://fonts.gstatic.com https://fonts.googleapis.com; connect-src https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com; media-src data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; frame-src 'none'; base-uri 'none'; form-action 'none'"

export function buildArtifactCSP(pluginView = false, assetOrigin?: string): string {
  if (!pluginView) return ARTIFACT_CSP
  const safeOrigin = sanitizeAssetOrigin(assetOrigin)
  const originSuffix = safeOrigin ? ` ${safeOrigin}` : ''
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'wasm-unsafe-eval' https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com",
    "style-src 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com",
    'font-src data: https://fonts.gstatic.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com',
    `img-src data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://fonts.gstatic.com https://fonts.googleapis.com${originSuffix}`,
    `connect-src https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com${originSuffix}`,
    `media-src data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com${originSuffix}`,
    'worker-src blob:',
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

const REACT_CDN = 'https://esm.sh/react@19.2.0'
const REACT_DOM_CDN = 'https://esm.sh/react-dom@19.2.0'

const THEME_VARS = [
  '--color-bg',
  '--color-surface',
  '--color-surface-2',
  '--color-ink',
  '--color-ink-2',
  '--color-ink-3',
  '--color-primary',
  '--color-primary-strong',
  '--color-primary-soft',
  '--color-on-primary',
  '--color-border',
  '--color-danger',
  '--color-danger-soft',
  '--font-sans',
  '--font-mono',
  '--radius-control',
  '--radius-card',
]

const RAMPS = {
  purple: ['#EEEDFE', '#534AB7', '#26215C', '#3C3489', '#CECBF6'],
  teal: ['#E1F5EE', '#0F6E56', '#04342C', '#085041', '#9FE1CB'],
  coral: ['#FAECE7', '#993C1D', '#4A1B0C', '#712B13', '#F5C4B3'],
  pink: ['#FBEAF0', '#993556', '#4B1528', '#72243E', '#F4C0D1'],
  gray: ['#F1EFE8', '#5F5E5A', '#2C2C2A', '#444441', '#D3D1C7'],
  blue: ['#E6F1FB', '#185FA5', '#042C53', '#0C447C', '#B5D4F4'],
  green: ['#EAF3DE', '#3B6D11', '#173404', '#27500A', '#C0DD97'],
  amber: ['#FAEEDA', '#854F0B', '#412402', '#633806', '#FAC775'],
  red: ['#FCEBEB', '#A32D2D', '#501313', '#791F1F', '#F7C1C1'],
} as const

const assetBridgeScript = `
(() => {
  let nextId = 1;
  const pending = new Map();
  window.addEventListener('message', (event) => {
    if (event.source !== parent) return;
    const message = event.data;
    if (message?.type !== 'jaz:artifact-resolve-asset-result' || typeof message.id !== 'string') return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(String(message.error)));
    else entry.resolve(message.asset);
  });
  const resolveAsset = (path) => {
    if (typeof path !== 'string' || !path.trim()) {
      return Promise.reject(new Error('Asset path is required'));
    }
    const id = 'asset-' + (nextId++);
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      parent.postMessage({ type: 'jaz:artifact-resolve-asset', id, path }, '*');
    });
  };
  window.jaz = Object.assign(window.jaz || {}, { resolveAsset });
})();
`

const wheelBridgeScript = `
(() => {
  document.addEventListener('wheel', (event) => {
    event.preventDefault()
    const { clientX, clientY, deltaX, deltaY, deltaMode, ctrlKey, shiftKey } = event
    parent.postMessage({ type: 'jaz:canvas-wheel', wheel: { clientX, clientY, deltaX, deltaY, deltaMode, ctrlKey, shiftKey } }, '*')
  }, { passive: false })
})();
`

const canvasMediaScript = `
(() => {
  const suspended = new WeakSet()
  const visibility = new IntersectionObserver((entries) => {
    for (const { target: video, isIntersecting } of entries) {
      if (isIntersecting) {
        if (suspended.delete(video) && video.muted) video.play().catch(() => {})
      } else if (video.muted && !video.paused && video !== document.pictureInPictureElement) {
        suspended.add(video)
        video.pause()
      }
    }
  })
  document.addEventListener('play', ({ target }) => {
    if (target instanceof HTMLVideoElement) visibility.observe(target)
  }, true)
  document.addEventListener('pause', ({ target }) => {
    if (target instanceof HTMLVideoElement && !suspended.has(target)) visibility.unobserve(target)
  }, true)
  document.addEventListener('emptied', ({ target }) => {
    if (!(target instanceof HTMLVideoElement)) return
    suspended.delete(target)
    visibility.unobserve(target)
  }, true)
})();
`

const canvasBridgeScript = `
(() => {
  let mutationObserver = null
  const fit = () => {
    const body = document.body
    if (!body || !innerWidth || !innerHeight) {
      return
    }
    body.style.transform = ''
    const contentWidth = Math.max(body.scrollWidth, document.documentElement.scrollWidth)
    const contentHeight = Math.max(body.scrollHeight, document.documentElement.scrollHeight)
    if (contentWidth && contentHeight) {
      const scale = Math.min(1, innerWidth / contentWidth, innerHeight / contentHeight)
      body.style.transform = scale < 1 ? 'scale(' + scale + ')' : ''
    }
    mutationObserver?.takeRecords()
  }
  let pending = false
  const schedule = () => {
    if (pending) {
      return
    }
    pending = true
    requestAnimationFrame(() => {
      pending = false
      fit()
    })
  }
  const attach = () => {
    const body = document.body
    if (!body) {
      return
    }
    const resizeObserver = new ResizeObserver(schedule)
    const observed = new Set()
    const watchTree = () => {
      for (const element of observed) {
        if (!element.isConnected) {
          resizeObserver.unobserve(element)
          observed.delete(element)
        }
      }
      const watch = (element) => {
        if (!element || observed.has(element) || observed.size >= 64) {
          return
        }
        observed.add(element)
        resizeObserver.observe(element)
      }
      watch(document.documentElement)
      watch(body)
      for (const child of body.children) {
        watch(child)
      }
      const root = document.getElementById('root')
      if (root) {
        watch(root)
        for (const child of root.children) {
          watch(child)
          for (const grandchild of child.children) {
            watch(grandchild)
          }
        }
      }
    }
    watchTree()
    mutationObserver = new MutationObserver(() => {
      watchTree()
      schedule()
    })
    mutationObserver.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true })
    if (document.fonts) {
      document.fonts.addEventListener('loadingdone', schedule)
      void document.fonts.ready.then(schedule)
    }
    fit()
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attach, { once: true })
  } else {
    attach()
  }
  window.addEventListener('load', schedule)
  window.addEventListener('resize', schedule)
  document.addEventListener('load', schedule, true)
})();
` + wheelBridgeScript + canvasMediaScript

type CanvasWheelPayload = Pick<WheelEvent, 'clientX' | 'clientY' | 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'shiftKey'>

function isCanvasWheelPayload(value: unknown): value is CanvasWheelPayload {
  if (!value || typeof value !== 'object') {
    return false
  }
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.clientX === 'number' && Number.isFinite(candidate.clientX) &&
    typeof candidate.clientY === 'number' && Number.isFinite(candidate.clientY) &&
    typeof candidate.deltaX === 'number' && Number.isFinite(candidate.deltaX) &&
    typeof candidate.deltaY === 'number' && Number.isFinite(candidate.deltaY) &&
    typeof candidate.deltaMode === 'number' && Number.isFinite(candidate.deltaMode) &&
    typeof candidate.ctrlKey === 'boolean' &&
    typeof candidate.shiftKey === 'boolean'
  )
}

export function forwardCanvasWheel(frame: HTMLIFrameElement | null, wheel: unknown): void {
  if (!frame || !frame.clientWidth || !frame.clientHeight || !isCanvasWheelPayload(wheel)) {
    return
  }
  const box = frame.getBoundingClientRect()
  frame.dispatchEvent(new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    clientX: box.x + (wheel.clientX * box.width) / frame.clientWidth,
    clientY: box.y + (wheel.clientY * box.height) / frame.clientHeight,
    deltaX: wheel.deltaX,
    deltaY: wheel.deltaY,
    deltaMode: wheel.deltaMode,
    ctrlKey: wheel.ctrlKey,
    shiftKey: wheel.shiftKey,
  }))
}

export function inlineJSON(value: unknown): string {
  return JSON.stringify(value ?? null).replace(/[<\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

// A view in a thread keeps one JSON value of its own, such as answers the
// person has not sent yet, which is there again when the view next opens.
function viewStateScript(state: unknown): string {
  return `
window.viewState = ${inlineJSON(state)}
window.setViewState = (value) => {
  window.viewState = value
  parent.postMessage({ type: 'jaz:artifact-view-state', state: value }, '*')
}
`
}

// A view draws `data` and hears of later changes, and of changes in what the
// thread's agent is doing. A card on the canvas also saves its data on its
// item, where the user's undo or the agent can change it.
function dataScript(data: unknown, agentState: AgentState = 'idle'): string {
  return `
(() => {
  const listeners = new Set()
  const watchers = new Set()
  window.data = ${inlineJSON(data)}
  window.agentState = '${agentState}'
  window.onAgentState = (listener) => {
    watchers.add(listener)
    return () => watchers.delete(listener)
  }
  window.saveData = (value) => {
    window.data = value
    parent.postMessage({ type: 'jaz:canvas-data', data: value }, '*')
  }
  window.onData = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  window.addEventListener('message', (event) => {
    if (event.source !== parent) {
      return
    }
    if (event.data?.type === 'jaz:canvas-data') {
      window.data = event.data.data
      listeners.forEach((listener) => listener(window.data))
    }
    if (event.data?.type === 'jaz:artifact-agent-state' && event.data.state !== window.agentState) {
      window.agentState = event.data.state
      watchers.forEach((listener) => listener(window.agentState))
    }
  })
})();
`
}

const canvasCSS = 'html,body{overflow:hidden!important}body{transform-origin:top left}*{scrollbar-width:none}'

// Tile-only extension: a tile's author designs blind, so the host measures
// what actually rendered — dead space below the content, overflow past the
// tile, clipped elements, broken images — and reports it as jaz:artifact-layout.
// The loop sees the problems in its next-run prompt. Inline artifacts auto-size
// to content, so they never load this.
const tileBridgeScript = `
(() => {
  const post = (data) => parent.postMessage(Object.assign({ type: 'jaz:artifact-layout' }, data), '*');
  const doc = document.documentElement;
  window.addEventListener('message', (event) => {
    const m = event && event.data;
    if (m && m.type === 'jaz:scale' && typeof m.scale === 'number') doc.style.zoom = String(m.scale);
  });
  function hideBroken() {
    let broken = 0;
    const imgs = document.images;
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) { img.style.visibility = 'hidden'; broken++; }
    }
    return broken;
  }
  function measure() {
    const body = document.body;
    if (!body) return;
    const overflowPx = Math.max(0, doc.scrollHeight - doc.clientHeight);
    const nodes = body.querySelectorAll('*');
    let contentBottom = 0, clipped = 0;
    const count = Math.min(nodes.length, 600);
    for (let i = 0; i < count; i++) {
      const el = nodes[i];
      if (el.classList && el.classList.contains('sr-only')) continue;
      const style = getComputedStyle(el);
      if (el.scrollHeight > el.clientHeight + 2 && (style.overflowY === 'hidden' || style.overflowY === 'clip')) clipped++;
      if (el.childElementCount !== 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const visible = style.visibility !== 'hidden' && ((el.textContent && el.textContent.trim() !== '') || /^(IMG|SVG|CANVAS|VIDEO)$/.test(el.tagName) || (style.backgroundColor && !/rgba?\\(\\s*0\\s*,\\s*0\\s*,\\s*0\\s*,\\s*0\\s*\\)/.test(style.backgroundColor)) || parseFloat(style.borderTopWidth) > 0);
      if (visible && rect.bottom > contentBottom) contentBottom = rect.bottom;
    }
    const ch = doc.clientHeight;
    const deadPx = Math.max(0, (ch - 12) - contentBottom);
    const deadPct = overflowPx > 0 ? 0 : Math.round((100 * deadPx) / Math.max(1, ch));
    post({ dead_space_pct: deadPct, overflow_px: Math.round(overflowPx), clipped: clipped, img_errors: hideBroken() });
  }
  let timer = null;
  function schedule() { if (timer) clearTimeout(timer); timer = setTimeout(measure, 500); }
  document.addEventListener('error', (event) => {
    const el = event && event.target;
    if (el && el.tagName === 'IMG') { el.style.visibility = 'hidden'; schedule(); }
  }, true);
  if (typeof ResizeObserver === 'function') new ResizeObserver(schedule).observe(doc);
  window.addEventListener('load', () => setTimeout(measure, 800));
  setTimeout(measure, 800);
})();
`

// The app's tokens as a sandboxed document receives them, with the diagram
// palette for the mode. The scheme is also the dark signal artifact JS reads:
// Jaz's dark mode is a class, so prefers-color-scheme inside a frame is unreliable.
export interface ArtifactTheme {
  scheme: 'light' | 'dark'
  vars: Record<string, string>
}

export function readArtifactTheme(root: HTMLElement = document.documentElement): ArtifactTheme {
  const style = getComputedStyle(root)
  const dark = root.classList.contains('dark')
  const vars = Object.fromEntries(THEME_VARS.map((name) => [name, style.getPropertyValue(name).trim()]))
  for (const [name, [fill, stroke, text, darkFill, darkStroke]] of Object.entries(RAMPS)) {
    vars[`--artifact-${name}-fill`] = dark ? darkFill : fill
    vars[`--artifact-${name}-stroke`] = dark ? darkStroke : stroke
    vars[`--artifact-${name}-text`] = dark ? fill : text
  }
  return { scheme: dark ? 'dark' : 'light', vars }
}

export function artifactThemeCSS({ scheme, vars }: ArtifactTheme): string {
  return `:root{color-scheme:${scheme};${Object.entries(vars).map(([name, value]) => `${name}:${value};`).join('')}}`
}

// Inline artifacts, board tiles and canvas HTML share the theme and CSP.
// Each surface adds its own layout and interaction bridge.
type HostOptions = {
  measureLayout?: boolean
  canvas?: boolean
  forwardWheel?: boolean
  data?: unknown
  agentState?: AgentState
  viewState?: unknown
  pluginView?: boolean
  assetOrigin?: string
  resolveAsset?: boolean
  hostScript?: string
}

export function buildArtifactDocument(input: ArtifactInput, theme: string, opts: HostOptions = {}): string {
  const page = isFullHTMLDocument(input.code)
  return artifactHead(page, theme, opts) + input.code + (page ? '' : '</body></html>')
}

export function buildHTMLFileDocument({ blob, kind }: HTMLFile, theme: string, opts: HostOptions = {}): Blob {
  const page = kind === 'page'
  return new Blob([artifactHead(page, theme, opts), blob, page ? '' : '</body></html>'], { type: 'text/html;charset=utf-8' })
}

function artifactHead(page: boolean, theme: string, opts: HostOptions) {
  const csp = buildArtifactCSP(opts.pluginView, opts.assetOrigin)
  const data = opts.canvas || opts.data !== undefined ? dataScript(opts.data, opts.agentState) : ''
  const viewState = opts.viewState !== undefined ? viewStateScript(opts.viewState) : ''
  const assets = opts.resolveAsset ? assetBridgeScript : ''
  const canvasBridge = opts.canvas ? canvasBridgeScript : opts.forwardWheel ? wheelBridgeScript : ''
  const bridge = hostBridge + (opts.measureLayout ? tileBridgeScript : '') + canvasBridge + data + viewState + assets + (opts.hostScript ?? '')
  const tokens = theme + hostTokens + (opts.canvas ? canvasCSS : '')
  // A board tile fills a fixed cell, so the document height must resolve to the
  // viewport — then a fragment using height:100% fills the tile. Inline
  // widgets grow to their content instead, so they must NOT get this.
  const css = page ? tokens : tokens + widgetCSS + (opts.measureLayout ? 'html,body{height:100%}' : '')
  return injectArtifactHost(page ? '' : '</head><body>', css, bridge, csp)
}

// A canvas component is CommonJS compiled from the agent's TSX. React and any
// other bare imports load from esm.sh, sharing one React instance.
export function buildComponentDocument(code: string, theme: string, data: unknown): string {
  const imports: Record<string, string> = {
    react: REACT_CDN,
    'react/jsx-runtime': `${REACT_CDN}/jsx-runtime`,
    'react-dom': REACT_DOM_CDN,
    'react-dom/client': `${REACT_DOM_CDN}/client`,
  }
  const packages = [...new Set([...code.matchAll(/require\("([^"]+)"\)/g)].map((match) => match[1]))]
  const main = `
const modules = {};
for (const name of ${JSON.stringify(packages)}) {
  modules[name] = await import(${JSON.stringify(Object.keys(imports))}.includes(name) ? name : 'https://esm.sh/' + name + '?external=react,react-dom');
}
const module = { exports: {} };
(function (require, module, exports) {
${code.replaceAll('</', '<\\/')}
})((name) => modules[name], module, module.exports);
const React = await import('react');
const { createRoot } = await import('react-dom/client');
createRoot(document.getElementById('root')).render(React.createElement(module.exports.default ?? module.exports));
`
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}"><style>${theme}${hostTokens}${widgetCSS}html,body,#root{height:100%}${canvasCSS}</style><script>${hostBridge}${canvasBridgeScript}${dataScript(data)}</script><script type="importmap">${JSON.stringify({ imports })}</script></head><body><div id="root"></div><script type="module">${main}</script></body></html>`
}

// Start the head before any authored bytes. The HTML parser merges attributes
// from a later html tag and closes the head at the body.
export function injectArtifactHost(code: string, css: string, bridge: string, csp: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">${contentSecurityMeta(csp)}<style>${css}</style><script>${bridge}</script>${code}`
}

function contentSecurityMeta(csp: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${csp}">`
}
