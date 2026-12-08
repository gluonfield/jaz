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
const { PublicThread } = await import('@/components/share/PublicThread')

const token = 'T'.repeat(43)
const thread = {
  messages: [
    { seq: 1, role: 'user', content: 'Chart the quotes', created_at: '', attachments: [{ id: 'a/1', name: 'quotes.csv', mime_type: 'text/csv', size: 12 }, { id: 'a2', name: 'part.png', mime_type: 'image/png', size: 34 }] },
    { seq: 3, role: 'assistant', content: 'Here it is', created_at: '' },
  ],
  artifacts: [{ seq: 2, title: 'Lead times' }],
}
const html = renderToStaticMarkup(createElement(PublicThread, { token, thread }))

test('a shared thread reads in order, with its artifact between the messages around it', () => {
  const order = ['Chart the quotes', 'Lead times', 'Here it is'].map((text) => html.indexOf(text))
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(order[0]).toBeGreaterThan(-1)
})

test('an artifact runs in a frame Cloud serves, with scripts and nothing else allowed', () => {
  const frame = html.match(/<iframe[^>]*>/)[0]
  expect(frame).toContain(`src="/v1/public/shares/${token}/artifacts/2"`)
  expect(frame).toContain('sandbox="allow-scripts"')
  expect(frame).toContain('referrerPolicy="no-referrer"')
  expect(frame).not.toContain('srcDoc')
  expect(html.match(/<iframe/g)).toHaveLength(1)
})

test('files are read from under the link itself: a picture is shown and anything else downloads', () => {
  expect(html).toContain(`href="/v1/public/shares/${token}/attachments/a%2F1?download=1"`)
  expect(html).toContain(`src="/v1/public/shares/${token}/attachments/a2"`)
})
