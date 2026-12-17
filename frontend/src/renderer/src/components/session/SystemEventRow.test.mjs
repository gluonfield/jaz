import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SystemEventRow } from './SystemEventRow'

test('document activity names the actor and document for old and new events', () => {
  for (const [kind, label, line] of [
    ['file_changed', 'Agents', 'Updated Instructions'],
    ['file_changed', 'AGENTS.md', 'Updated Instructions'],
    ['file_changed', 'BOTS.md', 'Updated Instructions'],
    ['file_edited', 'MEMORY.md', 'You edited Memory'],
    ['file_changed', 'Memory', 'Updated Memory'],
    ['file_edited', 'Instructions', 'You edited Instructions'],
  ]) {
    const event = { type: 'bot_activity', bot_activity: { kind, label } }
    expect(renderToStaticMarkup(createElement(SystemEventRow, { event }))).toContain(line)
  }
})
