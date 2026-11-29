import { afterAll, expect, test } from 'bun:test'

const worker = new globalThis.Worker(new globalThis.URL('./ChatLog.worker.mjs', import.meta.url).href)
const rendered = new Promise((resolve, reject) => {
  worker.onmessage = (event) => resolve(event.data)
  worker.onerror = reject
})
afterAll(() => worker.terminate())

test('bot chat renders saved attachments and resolves bot mentions without linking code or ambiguous names', async () => {
  const result = await rendered
  for (const html of result.attachments) {
    expect(html).toContain('pasted-text-1.txt')
    expect(html).toContain('alt="screenshot.png"')
    expect(html).toContain('/v1/sessions/bot-1/attachments/image-1')
  }
  expect(result.attachments[1]).toContain('Read these')
  expect(result.mentions).toContain('href="/bots/b"')
  expect(result.mentions).toContain('href="/bots/c"')
  expect(result.mentions).toContain('title="Planner"')
  expect(result.mentions).toContain('href="/bots/f"')
  expect(result.mentions).toContain('href="/bots/g"')
  expect(result.mentions).toContain('href="/bots/h"')
  expect(result.mentions.match(/href="\/bots\//g)).toHaveLength(7)
  expect(result.mentions).toContain('[@Shared name] [@Missing] remain text.')
  expect(result.mentions).toContain('<code>[@Business Opportunist]</code>')
  expect(result.mentions).toContain('<code>[@Business Opportunist](bot:b)</code>')
})

test('a send waiting on the server says so beside its message, adding no line; a refused one gains a line', async () => {
  expect((await rendered).delivery).toEqual({
    '': [{ lines: 2, sending: 0 }, { lines: 2, sending: 1 }, { lines: 3, sending: 0 }],
    'Read these': [{ lines: 3, sending: 0 }, { lines: 3, sending: 1 }, { lines: 4, sending: 0 }],
  })
})
