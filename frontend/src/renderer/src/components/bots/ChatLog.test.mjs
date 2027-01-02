import { afterAll, expect, test } from 'bun:test'
import { offscreen } from '../../../../../scripts/fixtures/offscreen.mjs'

const worker = new globalThis.Worker(new globalThis.URL('./ChatLog.worker.mjs', import.meta.url).href)
const rendered = new Promise((resolve, reject) => {
  worker.onmessage = (event) => resolve(event.data)
  worker.onerror = reject
})
afterAll(() => worker.terminate())

test('a title-only ACP save renders an openable artifact before the bot reply', async () => {
  const { deliveryHTML } = await rendered
  expect(deliveryHTML).toContain('World clock')
  expect(deliveryHTML).toContain('Saved to your Artifacts')
  expect(deliveryHTML).toMatch(/<button\b[^>]*>Open\b/)
  expect(deliveryHTML.indexOf('World clock')).toBeLessThan(deliveryHTML.indexOf('Here is the draft'))
  expect(deliveryHTML).not.toContain('MCP Tool')
})

test('bot Markdown waits for a path grant and keeps ambient credentials out of the image URL', async () => {
  const { pending, granted, requests } = await rendered
  const path = '/workspace/.worktrees/design/light.png'
  const endpoint = 'http://127.0.0.1:5299/v1/sessions/bot-1/file'
  expect(pending).toContain('Preview')
  expect(pending).not.toContain('src=')
  expect(pending).not.toContain('image unavailable')
  expect(requests).toEqual([{
    method: 'POST',
    url: `${endpoint}/grant?${new URLSearchParams({ path })}`,
    auth: 'Bearer local-key',
  }])
  const url = new URL(granted.match(/<img[^>]+src="([^"]+)"/)[1].replaceAll('&amp;', '&'))
  expect(url.origin + url.pathname).toBe(endpoint)
  expect(Object.fromEntries(url.searchParams)).toEqual({
    path, raw: '1', grant: 'file-grant', image: expect.any(String),
  })
})

test('bot chat renders saved attachments, images ahead of files, and resolves bot mentions without linking code or ambiguous names', async () => {
  const result = await rendered
  for (const html of result.attachments) {
    expect(html).toContain('pasted-text-1.txt')
    expect(html).toContain('alt="screenshot.png"')
    expect(html).toContain('/v1/sessions/bot-1/attachments/image-1')
    expect(html.indexOf('alt="screenshot.png"')).toBeLessThan(html.indexOf('pasted-text-1.txt'))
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

test('a bot chat keeps a menu button on each message whatever the thread takes, and a reply shows the message it answers', async () => {
  const [open, readOnly, none] = (await rendered).replies
  expect(open).toEqual({ anchors: ['ebot-1:7', 'm4'], menuButtons: 2, quote: 'In reply toExcerpt from the earlier message', quoteLeads: true })
  expect(readOnly).toEqual(open)
  expect(none).toEqual({ ...open, quoteLeads: false })
})

test('a bot chat shows each message\'s reactions, and lets the reader change them only where the thread takes reactions', async () => {
  const [open, closed] = (await rendered).reactions
  expect(open).toEqual(['❤️ 1 true toggles', '🚀 3 false toggles', '👍 1 true toggles'])
  expect(closed).toEqual(['❤️ 1 true shown', '🚀 3 false shown', '👍 1 true shown'])
})

test('a regular transcript offers direct Copy on saved and live messages with old reply and reaction data', async () => {
  const { regular, regularActions } = await rendered
  expect(regularActions).toEqual(Array.from({ length: 3 }, () => ['Copy', null, null]))
  expect(regular).not.toContain('Excerpt from the earlier message')
  expect(regular).not.toContain('data-reply-anchor')
})

test('bot metadata updates skip unchanged bubbles, keep mentions current and release React timings', async () => {
  const { result, seen } = await offscreen('chat-updates', null, {}, 45_000)
  expect(seen).toBe(false)
  expect(result.linked).toBe(true)
  expect(result.grouped).toBe(true)
  expect(result.repeated).toBe(0)
  expect(result.recorded).toBeGreaterThan(0)
  expect(result.retained).toEqual(['unrelated'])
  expect(result.plain).toBe(true)
  expect(result.edited).toBe('Revision 5')
}, 60_000)
