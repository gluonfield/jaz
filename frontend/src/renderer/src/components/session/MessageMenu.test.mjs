import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MessageMenuRows } from '@/components/bots/MessageMenu'
import { ReactionActions } from './Reactions'
import { ReplyActions } from './Reply'

const QUICK = ['❤️', '👍', '👎', '‼️', '😂', '✅'].map((emoji) => `React with ${emoji}`)

// The rows of a message's menu, by what the thread takes.
function rows(message, { replies = false, reactions = false } = {}) {
  const seen = []
  let row = null
  new globalThis.HTMLRewriter()
    .on('button', {
      element: (element) => {
        row = element.getAttribute('aria-label')
        if (row) seen.push(row)
      },
      text: (chunk) => {
        if (!row && chunk.text.trim()) seen.push(chunk.text.trim())
      },
    })
    .transform(renderToStaticMarkup(
      createElement(ReplyActions, { value: { start: replies ? () => {} : undefined, jump: () => {} } },
        createElement(ReactionActions, { value: reactions ? () => {} : null },
          createElement(MessageMenuRows, { message: { role: 'assistant', reactions: [], ...message }, onCopy: () => {}, onClose: () => {} }),
        ),
      ),
    ))
  return seen
}

test('a message\'s menu offers reactions, Reply and Copy, each only where the thread takes it', () => {
  const saved = { anchor: 'm4', text: 'Here is the draft' }
  expect(rows(saved, { replies: true, reactions: true })).toEqual([...QUICK, 'More emoji', 'Reply', 'Copy'])
  expect(rows(saved, { replies: true })).toEqual(['Reply', 'Copy'])
  expect(rows(saved, { reactions: true })).toEqual([...QUICK, 'More emoji', 'Copy'])
  expect(rows(saved)).toEqual(['Copy'])
})

test('a message still being sent can only be copied, and one without text only reacted to', () => {
  expect(rows({ text: 'On its way' }, { replies: true, reactions: true })).toEqual(['Copy'])
  expect(rows({ anchor: 'm5', text: '' }, { replies: true, reactions: true })).toEqual([...QUICK, 'More emoji'])
})
