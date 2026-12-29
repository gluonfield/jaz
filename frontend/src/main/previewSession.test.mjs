import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'

const bundle = await build({ entrypoints: [new URL('./previewSession.ts', import.meta.url).pathname], target: 'node', format: 'cjs', external: ['electron'] })
if (!bundle.success) throw new AggregateError(bundle.logs)
const evaluate = new Function('require', 'module', 'exports', '__dirname', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)

function contents(id, type, hostWebContents) {
  return { id, hostWebContents, sent: [], getType: () => type, isDestroyed: () => false, send(...message) { this.sent.push(message) } }
}

test('a side browser page and its popups open new tabs in the conversation that owns the page, and app links need a conversation on screen', () => {
  const module = { exports: {} }
  evaluate((name) => name === 'electron' ? {} : require(name), module, module.exports, import.meta.dir)
  const { canOpenPreviewURL, openPreviewURL, registerPreviewPopupOwner, setPreviewURLTarget } = module.exports
  const app = contents(1, 'window')
  const page = contents(2, 'webview', app)
  const popup = contents(3, 'window')
  registerPreviewPopupOwner(popup, page)
  expect(canOpenPreviewURL(page)).toBe(true)
  expect(openPreviewURL('http://localhost:5180/', page)).toBe(true)
  expect(openPreviewURL('http://localhost:5180/login', popup)).toBe(true)
  expect(app.sent).toEqual([
    ['jaz:browser-page', 2, { type: 'tab', url: 'http://localhost:5180/' }],
    ['jaz:browser-page', 2, { type: 'tab', url: 'http://localhost:5180/login' }],
  ])
  expect(canOpenPreviewURL(app)).toBe(false)
  expect(openPreviewURL('http://localhost:3000/', app)).toBe(false)
  setPreviewURLTarget(app, true)
  expect(openPreviewURL('http://localhost:3000/', app)).toBe(true)
  setPreviewURLTarget(app, false)
  expect(openPreviewURL('http://localhost:3001/', app)).toBe(false)
  expect(app.sent.slice(2)).toEqual([['jaz:open-preview-url', 'http://localhost:3000/']])
  expect(page.sent).toEqual([])
  expect(popup.sent).toEqual([])
})
