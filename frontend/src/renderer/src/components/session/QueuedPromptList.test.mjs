import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const previousWindow = globalThis.window
const previousStorage = globalThis.localStorage
const previousDocument = globalThis.document
globalThis.window ??= { addEventListener: () => {} }
globalThis.localStorage ??= { getItem: () => null }
globalThis.document ??= {
  documentElement: { classList: { toggle: () => {} }, style: { removeProperty: () => {} } },
}
const { QueuedPromptList } = await import('./QueuedPromptList')
globalThis.window = previousWindow
globalThis.localStorage = previousStorage
globalThis.document = previousDocument

test('unsupported live steering leaves queued prompts editable and removable', () => {
  const props = {
    prompts: [{ id: 'waiting', text: 'Continue after the current turn' }],
    onDelete: () => {},
    onEdit: () => {},
    onReorder: () => {},
  }
  const queue = renderToStaticMarkup(createElement(QueuedPromptList, props))
  expect(queue).toContain('Continue after the current turn')
  expect(queue).toContain('Edit queued prompt')
  expect(queue).toContain('Delete queued prompt')
  expect(queue).not.toContain('Steer')
  expect(renderToStaticMarkup(createElement(QueuedPromptList, { ...props, onSteer: () => {} }))).toContain('Steer')
})
