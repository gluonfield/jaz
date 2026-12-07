import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { rehypeStreamReveal, streamingMarkdown } from './streamingMarkdown'

const FENCE = '`'.repeat(3)
const REPLY = [
  '## Choosing a process',
  '',
  'For **20,000 parts a year**, stamping wins. Allow `6 to 8 weeks` and read [the guide](https://example.com/guide) first, **every\ntime**.',
  '',
  '- **Stamping** suits flat parts',
  '- Laser needs no tooling',
  '- [ ] Order samples',
  '',
  FENCE + 'sh',
  'cat parts.csv \\',
  '| sort',
  FENCE,
  '',
  '| Process | Tooling | Best for |',
  '| --- | --- | --- |',
  '| Stamping | High | Flat parts in volume |',
  '| Laser and press brake | None | **Short** runs |',
  '',
  'Start with laser-cut prototypes.',
].join('\n')

function render(text) {
  return renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeStreamReveal] }, text),
  )
}

function visible(html) {
  return html.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<[^>]+>/g, '')
}

function pieces(html) {
  return [...html.matchAll(/data-reveal="(\d+)"/g)].map((match) => Number(match[1]))
}

test('a reply streamed a character at a time never shows raw Markdown or a ragged table', () => {
  for (let length = 1; length <= REPLY.length; length++) {
    const html = render(streamingMarkdown(REPLY.slice(0, length)).text)
    expect(visible(html)).not.toMatch(/[|`[\]#]|\*\*/)
    for (const row of html.match(/<tr[\s\S]*?<\/tr>/g) ?? []) {
      expect(row.match(/<t[hd]/g)).toHaveLength(3)
      expect(row).not.toMatch(/<t[hd][^>]*><\/t[hd]>/)
    }
  }
})

test('each draw marks what it added as new and everything drawn before as settled', () => {
  let drawn = 0
  let settled = 0
  for (let length = 1; length <= REPLY.length; length++) {
    const shown = streamingMarkdown(REPLY.slice(0, length))
    const offsets = pieces(render(shown.text))
    expect(offsets.length).toBeGreaterThanOrEqual(drawn)
    offsets.forEach((offset, index) => {
      expect([length, index, offset >= settled]).toEqual([length, index, index >= drawn])
    })
    drawn = offsets.length
    settled = shown.settled
  }
})

test('the whole reply reads the same streamed as settled', () => {
  const streamed = visible(render(streamingMarkdown(REPLY).text))
  const settled = visible(renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm] }, REPLY)))
  expect(streamed).toBe(settled)
})

test('a table waits for its delimiter row and each row for its last cell', () => {
  const shown = (text) => streamingMarkdown(text).text
  expect(shown('Intro\n\n| A | B |')).toBe('Intro\n\n')
  expect(shown('Intro\n\n| A | B |\n| --- | -')).toBe('Intro\n\n')
  expect(shown('| A | B |\n| --- | --- |')).toBe('| A | B |\n| --- | --- |')
  expect(shown('| A | B |\n| --- | --- |\n| 1 |')).toBe('| A | B |\n| --- | --- |\n')
  expect(shown('| A | B |\n| --- | --- |\n| 1 | 2 |')).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |')
  expect(shown('| not a table |\nplain text')).toBe('| not a table |\nplain text')
})

test('code streams as written, pipes and all', () => {
  const code = FENCE + 'sh\ncat parts.csv \\\n| so'
  expect(streamingMarkdown(code)).toEqual({ text: code, settled: code.length })
  expect(render(code)).not.toContain('data-reveal')
})

test('a table row is revealed whole and its words are left alone', () => {
  const html = render('| A | B |\n| --- | --- |\n| one two | three |')
  expect(html.match(/<tr data-reveal/g)).toHaveLength(2)
  expect(html).not.toContain('<span')
})
