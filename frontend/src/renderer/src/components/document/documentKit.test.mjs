import { describe, expect, test } from 'bun:test'
import { Editor } from '@tiptap/core'
import { markdownLinkTarget } from '@/lib/markdownLinks'
import { savedMarkdown } from '@/lib/savedMarkdown'
import { documentKit, replaceSource } from './documentKit'

const open = (markdown) => new Editor({ element: null, extensions: documentKit(), content: markdown, contentType: 'markdown' })

// sources lists the Markdown each source node holds, in document order.
function sources(editor) {
  const found = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name.startsWith('source')) found.push({ pos, source: node.attrs.source })
  })
  return found
}

const at = (editor, start) => sources(editor).find(({ source }) => source.startsWith(start)).pos

describe('document editor', () => {
  // A report as agents write it, with everything the reader draws that the
  // editor's own Markdown would rewrite or lose.
  const report = [
    '# Route comparison',
    'Cost is \\(c = m + t\\) per part, or $$c_{max}$$ at worst.[^quote]',
    '',
    '| Route | Cost |',
    '| --- | ---: |',
    '| Press | £1 |',
    '',
    '- [ ] Confirm the press',
    '- [x] Price the blank',
    '  - [ ] Ask for a second quote',
    '',
    '1. Run the check',
    '   ```sh',
    '   make check',
    '     --strict',
    '   ```',
    '2. Read ![the plot](<plots/first run.png> "Run 1")',
    '',
    '~~~jaz-artifact Route chart',
    '<svg viewBox="0 0 10 10"></svg>',
    '~~~',
    '',
    '\\[',
    'E = mc^2',
    '\\]',
    '',
    '$$',
    'a_1 + b_2',
    '$$',
    'Nothing ships before the audit.',
    '',
    '[^quote]: The March quote, [on file](quotes/march.md).',
    '',
  ].join('\n')

  test('keeps what it cannot edit as the Markdown it was written in', () => {
    const editor = open(report)
    expect(sources(editor).map(({ source }) => source)).toEqual([
      '\\(c = m + t\\)',
      '$$c_{max}$$',
      '[^quote]',
      '```sh\nmake check\n  --strict\n```',
      '![the plot](<plots/first run.png> "Run 1")',
      '~~~jaz-artifact Route chart\n<svg viewBox="0 0 10 10"></svg>\n~~~',
      '\\[\nE = mc^2\n\\]',
      '$$\na_1 + b_2\n$$',
      '[^quote]: The March quote, [on file](quotes/march.md).',
    ])
    expect(editor.getJSON().content.filter((node) => node.type === 'taskList' || node.type === 'table')).toHaveLength(2)
    expect(savedMarkdown(editor, report)).toBe(report)
    const reopened = open(editor.getMarkdown())
    expect(reopened.getJSON()).toEqual(editor.getJSON())
    reopened.destroy()
    editor.destroy()
  })

  test('saves an edit without rewriting the rest', () => {
    const editor = open(report)
    let audit = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text.includes('audit.')) audit = pos + node.text.length
    })
    editor.view.dispatch(editor.state.tr.insertText(' Ever', audit))
    expect(savedMarkdown(editor, report)).toBe(report.replace('audit.', 'audit. Ever'))
    editor.destroy()
  })

  test('round-trips links with literal delimiters and leaves ordinary links intact', () => {
    const markdown = String.raw`[Guide](https://example.com/guide "Reference") and [**Build**](<reports\\Build (1) \<draft\>.md> "Local report")`
    const editor = open(markdown)
    expect(editor.getMarkdown()).toBe(markdown)
    const reopened = open(editor.getMarkdown())
    expect(reopened.getJSON()).toEqual(editor.getJSON())
    reopened.destroy()
    editor.destroy()
  })

  test.each([
    ['file:///work/100%2520%20brief.pdf#page=4&text=one%2Btwo', '/work/100%20 brief.pdf', { page: 4, text: 'one+two' }],
    ['file://localhost/work/Cost%20plan.xlsx#Line%20items!B7:D9', '/work/Cost plan.xlsx', { sheet: 'Line items', range: 'B7:D9' }],
    ['file:///C:/work/sample%20code.ts:62:3', 'C:/work/sample code.ts', { line: 62 }],
  ])('dispatches a local Markdown link to the file reader without browser navigation (%s)', (href, path, location) => {
    const markdown = `[Open file](${href})`
    const editor = open(markdown)
    const mark = editor.state.doc.firstChild.firstChild.marks[0]
    const [tag, attrs] = mark.type.spec.toDOM(mark, true)
    expect(tag).toBe('a')
    expect(attrs.href).toBe('#')
    expect(markdownLinkTarget(attrs['data-file-href'], 'Open file', { sessionId: 'thread', documentPath: '/work/doc.md' })).toEqual({
      kind: 'file', file: { path, location },
    })
    expect(editor.getMarkdown()).toBe(markdown)
    editor.destroy()
  })

  test('a remote file URL stays inert even with a local filename as its label', () => {
    const label = '/work/sample.pdf'
    const editor = open(`[${label}](file://host.example/share/report.pdf)`)
    const mark = editor.state.doc.firstChild.firstChild.marks[0]
    const [, attrs] = mark.type.spec.toDOM(mark, true)
    expect(attrs.href).toBe('#')
    expect(markdownLinkTarget(attrs['data-file-href'], label, { sessionId: 'thread' })).toBeNull()
    editor.destroy()
  })

  test('edits a table in its cells and writes it as a Markdown table', () => {
    const editor = open(report)
    let press = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Press') press = pos + node.text.length
    })
    editor.view.dispatch(editor.state.tr.insertText(' brake', press))
    editor.chain().setTextSelection(press).addRowAfter().run()
    const saved = savedMarkdown(editor, report)
    expect(saved).toBe(report.replace('| Route | Cost |\n| --- | ---: |\n| Press | £1 |', '| Route       | Cost |\n| ----------- | ----: |\n| Press brake | £1   |\n|             |      |'))
    const reopened = open(saved)
    expect(reopened.getMarkdown()).toBe(editor.getMarkdown())
    reopened.destroy()
    editor.destroy()
  })

  test('replaces a block with whatever its edited Markdown now is', () => {
    const editor = open(report)
    replaceSource(editor, at(editor, '~~~jaz'), '~~~jaz-artifact Route chart\n<svg viewBox="0 0 20 20"></svg>\n~~~\n\nPrices are *per part*.')
    replaceSource(editor, at(editor, '$$c_{max}'), '\\(c_{max}\\) and **no more**')
    replaceSource(editor, at(editor, '\\['), '')
    replaceSource(editor, at(editor, '![the plot]'), 'the plot')
    const saved = savedMarkdown(editor, report)
    expect(saved).toBe(
      report
        .replace('or $$c_{max}$$ at', 'or \\(c_{max}\\) and **no more** at')
        .replace('0 0 10 10"></svg>\n~~~\n', '0 0 20 20"></svg>\n~~~\n\nPrices are *per part*.\n')
        .replace('2. Read ![the plot](<plots/first run.png> "Run 1")', '2. Read the plot')
        .replace('\\[\nE = mc^2\n\\]\n\n', ''),
    )
    const reopened = open(saved)
    expect(reopened.getJSON()).toEqual(editor.getJSON())
    reopened.destroy()
    editor.destroy()
  })
})
