import { afterEach, expect, spyOn, test } from 'bun:test'
import { fetchPublicShare, publicAppContentPath, publicShareToken, publicThreadItems } from '@/lib/publicShare'

const token = 'A'.repeat(43)

afterEach(() => {
  globalThis.fetch.mockRestore?.()
})

test('only a path under /share is a public page, and it keeps whatever token it was given', () => {
  expect(publicShareToken(`/share/${token}`)).toBe(token)
  expect(publicShareToken(`/share/${token}/`)).toBe(token)
  expect(publicShareToken('/share')).toBe('')
  expect(publicShareToken('/share/not-a-token')).toBe('not-a-token')
  expect(publicShareToken('/shared')).toBeNull()
  expect(publicShareToken(`/sessions/${token}`)).toBeNull()
  expect(publicShareToken('/')).toBeNull()
})

test('a shared thread reads in sequence, artifacts between the messages around them', () => {
  const items = publicThreadItems({
    messages: [
      { seq: 1, role: 'user', content: 'Chart it', created_at: '' },
      { seq: 2, role: 'assistant', content: 'Here', created_at: '' },
      { seq: 5, role: 'assistant', content: 'Done', created_at: '' },
    ],
    artifacts: [{ seq: 4, title: 'Second' }, { seq: 3, title: 'First' }],
  })
  expect(items.map((item) => 'message' in item ? item.message.content : item.artifact.title)).toEqual(['Chart it', 'Here', 'First', 'Second', 'Done'])
})

test('an app is read only from the bundle its own link pins', () => {
  const own = `/v1/public/shares/${token}/bundle/3/index.html`
  const app = (content_url) => ({ kind: 'artifact', description: '', entry_path: 'index.html', content_url })
  expect(publicAppContentPath(token, app(own))).toBe(own)
  expect(publicAppContentPath(token, app(`/v1/public/shares/${'B'.repeat(43)}/bundle/3/index.html`))).toBeNull()
  expect(publicAppContentPath(token, app('https://elsewhere.example/index.html'))).toBeNull()
  expect(publicAppContentPath(token, app('/v1/apps/a1/content'))).toBeNull()
})

test('a snapshot is read without credentials, and a removed link reads as gone', async () => {
  const share = { kind: 'thread', title: 'Plan', shared_at: '2026-12-08T10:00:00Z', thread: { messages: [], artifacts: [] } }
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(share))
  expect(await fetchPublicShare(token)).toEqual(share)
  expect(fetch.mock.calls[0][0]).toBe(`/v1/public/shares/${token}`)
  expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' })

  fetch.mockImplementation(async () => Response.json({ error: 'not found' }, { status: 404 }))
  expect(await fetchPublicShare(token)).toBeNull()

  fetch.mockImplementation(async () => new Response('', { status: 503 }))
  expect(fetchPublicShare(token)).rejects.toThrow('503')
})

test('a malformed token is never sent to the server', async () => {
  const fetch = spyOn(globalThis, 'fetch')
  expect(await fetchPublicShare('')).toBeNull()
  expect(await fetchPublicShare('../threads/t1')).toBeNull()
  expect(await fetchPublicShare(token + 'A')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})
