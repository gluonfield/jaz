import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// The theme is read from the page as the code highlighter loads.
globalThis.window ??= { addEventListener: () => {}, matchMedia: () => ({ matches: false, addEventListener: () => {} }) }
globalThis.localStorage ??= { getItem: () => null }
globalThis.document ??= {
  compatMode: 'CSS1Compat',
  documentElement: {
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    style: { setProperty: () => {}, removeProperty: () => {} },
  },
}
const { PublicMarkdown } = await import('@/components/share/PublicMarkdown')

const render = (text) => renderToStaticMarkup(createElement(PublicMarkdown, { text }))

test('a public page links to the web and nowhere inside the workspace', () => {
  const html = render('[Docs](https://example.com/docs), [thread](/sessions/t1), [file](/Users/me/notes.md), [skill](jaz://skills/x) and [script](javascript:alert(1)).')
  expect(html).toContain('href="https://example.com/docs"')
  expect(html).toContain('rel="noopener noreferrer nofollow"')
  expect(html.match(/<a /g)).toHaveLength(1)
  expect(html).toContain('thread')
  expect(html).not.toContain('/sessions/t1')
  expect(html).not.toContain('/Users/me')
  expect(html).not.toContain('jaz://')
  expect(html).not.toContain('javascript:')
})

test('a public page loads no image by itself', () => {
  const html = render('![Chart](https://tracker.example/pixel.png) ![Local](/Users/me/chart.png) [![Badge](https://tracker.example/badge.svg)](https://example.com)')
  expect(html).not.toContain('<img')
  expect(html).toContain('href="https://tracker.example/pixel.png"')
  expect(html).toContain('Chart')
  expect(html).toContain('Local')
  expect(html).not.toContain('/Users/me')
  expect(html).not.toContain('badge.svg')
  expect(html.match(/<a /g)).toHaveLength(2)
})

test('an artifact or a map in a public document stands as its title, and nothing of it runs or loads', () => {
  const html = renderToStaticMarkup(createElement(PublicMarkdown, {
    asDocument: true,
    text: '```jaz-artifact Costs\n<button onclick="parent.location=1">Go</button>\n```\n\n```jaz-map\n{"title":"Sites","places":[{"name":"A","latitude":52.2,"longitude":0.1}]}\n```',
  }))
  expect(html).toContain('Costs · Interactive artifact')
  expect(html).toContain('Sites · Map')
  expect(html).not.toContain('<iframe')
  expect(html).not.toContain('onclick')
})

test('prose, tables and math read as they do in a thread', () => {
  const html = render('**Bold** \\(x^2\\)\n\n| a | b |\n| - | - |\n| 1 | 2 |')
  expect(html).toContain('<strong>Bold</strong>')
  expect(html).toContain('class="katex"')
  expect(html).toContain('<table>')
})
