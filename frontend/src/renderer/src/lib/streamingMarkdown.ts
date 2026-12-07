import type { Element, ElementContent, Root } from 'hast'

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const TABLE_ROW = /^ {0,3}\|/
const DELIMITER_ROW = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const BLOCK_MARKER = /^ {0,3}(#{1,6}|[-+*]( \[[ xX]?\]? ?)?|\d{1,9}[.)]?|`{1,2}|~{1,2})$/
const LINK_TARGET = /!?\[([^[\]]*)\](\([^)\s]*)?$/
const LINK_LABEL = /!?\[(?=[^[\]]*$)/

function cellCount(row: string): number {
  return row.trim().replace(/^\||\|$/g, '').split('|').length
}

function closed(row: string): boolean {
  return row.trimEnd().endsWith('|')
}

// Where the text stops being settled: a table header waits for its delimiter
// row and a body row for its last cell, since either shows as raw pipes or a
// ragged row until then. A marker with nothing after it waits for its block.
function settledLength(text: string, lines: string[], table: number): number {
  const last = lines.length - 1
  const end = lines[last] === '' ? last - 1 : last
  const startOf = (line: number) => lines.slice(0, line).join('\n').length + (line ? 1 : 0)
  if (table < 0) return BLOCK_MARKER.test(lines[last]) ? startOf(last) : text.length
  if (end === table) return startOf(table)
  const delimiter = lines[table + 1]
  const delimits = DELIMITER_ROW.test(delimiter) && cellCount(delimiter) === cellCount(lines[table])
  if (end === last && end === table + 1 && !(delimits && closed(delimiter))) return startOf(table)
  if (!delimits || end < last || end === table + 1) return text.length
  return closed(lines[end]) && cellCount(lines[end]) >= cellCount(lines[table]) ? text.length : startOf(end)
}

// Closes what the last block has opened so far, so its markers never show:
// a link reads as its label until its target is whole.
function closeInline(block: string): string {
  let out = block.replace(LINK_TARGET, '$1').replace(LINK_LABEL, '').replace(/(?<!\*)\*$/, '')
  if ((out.match(/`/g)?.length ?? 0) % 2) out = out.endsWith('`') ? out.slice(0, -1) : out + '`'
  if ((out.replace(/`[^`]*`/g, '').match(/\*\*/g)?.length ?? 0) % 2) {
    out = out.endsWith('**') ? out.slice(0, -2) : out.trimEnd() + '**'
  }
  return out
}

// Markdown still arriving, cut and closed so that it renders as the reply will
// read once whole. `settled` is how much of `text` is final; the rest is the
// closing this added.
export function streamingMarkdown(source: string): { text: string; settled: number } {
  const lines = source.split('\n')
  let fenced = false
  let table = -1
  let offset = 0
  let block = 0
  lines.forEach((line, index) => {
    offset += line.length + 1
    if (index === lines.length - 1 && line === '') return
    if (FENCE.test(line)) fenced = !fenced
    if (line === '' || FENCE.test(line)) block = offset
    if (fenced || !TABLE_ROW.test(line)) table = -1
    else if (table < 0) table = index
  })
  const cut = source.slice(0, settledLength(source, lines, table))
  if (fenced) return { text: cut, settled: cut.length }
  const head = cut.slice(0, block)
  const open = closeInline(cut.slice(block))
  return { text: head + open, settled: head.length + open.replace(/[`*]+$/, '').length }
}

function reveal(tagName: string, offset: number, children: ElementContent[]): Element {
  return { type: 'element', tagName, properties: { dataReveal: offset }, children }
}

// Marks what a streaming reply reveals piece by piece with the source offset it
// starts at: each word, each inline code span and each table row. Code blocks
// stay as they are, and a table row is revealed whole.
export function rehypeStreamReveal() {
  return (tree: Root) => {
    let cursor = 0
    const mark = (parent: Root | Element) => {
      parent.children = parent.children.flatMap((child): ElementContent[] => {
        if (child.type !== 'element' && child.type !== 'text') return [child as ElementContent]
        const offset = child.position?.start.offset ?? cursor
        if (child.type === 'text') {
          cursor = offset + child.value.length
          if (parent.type === 'root' || !child.value.trim()) return [child]
          const lead = child.value.length - child.value.trimStart().length
          const words = [...child.value.matchAll(/\S+\s*/g)].map((word) =>
            reveal('span', offset + word.index, [{ type: 'text', value: word[0] }]))
          return lead ? [{ type: 'text', value: child.value.slice(0, lead) }, ...words] : words
        }
        if (child.tagName === 'tr' || child.tagName === 'code') {
          child.properties.dataReveal = offset
        } else if (child.tagName !== 'pre') {
          mark(child)
        }
        cursor = child.position?.end.offset ?? cursor
        return [child]
      })
    }
    mark(tree)
  }
}

function textLength(node: ElementContent): number {
  if (node.type === 'text') return node.value.length
  return node.type === 'element' ? node.children.reduce((sum, child) => sum + textLength(child), 0) : 0
}

// A column's share of the table by its longest cell, in three steps, so widths
// hold while rows arrive and move only when a column outgrows its step.
export function tableColumnWeights(table: Element): number[] {
  const longest: number[] = []
  const visit = (node: ElementContent) => {
    if (node.type !== 'element') return
    if (node.tagName !== 'tr') return node.children.forEach(visit)
    node.children.filter((cell) => cell.type === 'element').forEach((cell, column) => {
      longest[column] = Math.max(longest[column] ?? 0, textLength(cell))
    })
  }
  visit(table)
  return longest.map((length) => (length <= 14 ? 1 : length <= 34 ? 1.6 : 2.4))
}
