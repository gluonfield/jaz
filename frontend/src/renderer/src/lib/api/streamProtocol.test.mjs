import { expect, test } from 'bun:test'
import { readSessionMessageStream } from './streamProtocol'

function streamResponse(...events) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
  return Promise.resolve(new globalThis.Response(body, { status: 200 }))
}

test('reports acknowledgement before a subsequent agent failure', async () => {
  const events = []
  const stream = readSessionMessageStream(
    streamResponse({ type: 'accepted' }, { type: 'error', error: 'agent failed' }, { type: 'done' }),
    (event) => events.push(event.type),
  )
  await expect(stream).rejects.toThrow('agent failed')
  expect(events).toEqual(['accepted', 'error'])
})

test('reports the reason the server refused the request', async () => {
  const response = globalThis.Response.json({ error: 'message is required' }, { status: 400 })
  await expect(readSessionMessageStream(Promise.resolve(response), () => {})).rejects.toThrow('message is required')
})

test('rejects a stream that closes without acknowledging the message', async () => {
  const stream = readSessionMessageStream(streamResponse({ type: 'done' }), () => {})
  await expect(stream).rejects.toThrow('Message acknowledgement was not received.')
})
