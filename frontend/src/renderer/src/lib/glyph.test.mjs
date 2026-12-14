import { expect, test } from 'bun:test'
import { build } from 'bun'

const bundle = await build({ entrypoints: [new URL('./glyph.ts', import.meta.url).pathname], target: 'browser', format: 'cjs' })
const mod = { exports: {} }
new Function('module', 'exports', await bundle.outputs[0].text())(mod, mod.exports)
const { isGlyph } = mod.exports

const base64 = (svg) => `data:image/svg+xml;base64,${btoa(svg)}`

test('SVGs in one neutral ink are glyphs the host recolours', () => {
  const tasksSidebar = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.33"><circle cx="10" cy="10" r="8.33"/><path d="m7.5 10 1.67 1.67 3.33-3.33"/></svg>'
  const revit = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="currentColor"><path fill-rule="evenodd" d="M5 1h14l7 6v6l-6 4 7 6h-8l-6-7h-2v7H5V1Z"/><path d="M7 26h1v5H7z"/></svg>'
  const tasksServer = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#1f2328" stroke-width="1.75"><circle cx="12" cy="12" r="10"/></svg>'
  const unfilled = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000" d="M0 0h9v9z"/><path d="M9 9h9v9z"/></svg>'
  const darkScheme = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" fill="none"><style>@media (prefers-color-scheme: dark) { .h { fill: white } }</style><path class="h" d="M40 4 6 24v48z" fill="black"/></svg>'
  const clipped = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none"><g clip-path="url(#c)"><path fill="#242424" d="M80 15H18v24z"/></g><defs><clipPath id="c"><rect width="128" height="128" fill="white"/></clipPath></defs></svg>'
  for (const svg of [tasksSidebar, revit, tasksServer, unfilled, darkScheme, clipped]) expect(isGlyph(base64(svg))).toBe(true)
  const tenders = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.75"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/></svg>'
  expect(isGlyph(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(tenders)}`)).toBe(true)
})

test('brand colours and colour artwork stay logos', () => {
  const tasksLogo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none"><rect width="128" height="128" rx="28" fill="#2563EB"/><circle cx="64" cy="64" r="34" stroke="#FFFFFF" stroke-width="8"/></svg>'
  const plated = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 40 40" fill="currentColor"><rect x="-4" y="-4" width="40" height="40" rx="8" fill="#f5f6f7"/><path d="M5 1h14v6H5z"/></svg>'
  const brand = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#7856FF"><path d="M0 0h9v9z"/></svg>'
  const notion = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 63"><style>.st0{fill:#FFFFFF;}</style><path class="st0" d="M3 2h34v40z"/><path d="M0 0h9v9z"/></svg>'
  const gradient = '<svg xmlns="http://www.w3.org/2000/svg"><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient><path fill="url(#g)" d="M0 0h9v9z"/></svg>'
  const photo = '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,AA=="/></svg>'
  for (const svg of [tasksLogo, plated, brand, notion, gradient, photo]) expect(isGlyph(base64(svg))).toBe(false)
  expect(isGlyph('data:image/png;base64,iVBORw0KGgo=')).toBe(false)
  expect(isGlyph('https://example.com/icon.svg')).toBe(false)
})
