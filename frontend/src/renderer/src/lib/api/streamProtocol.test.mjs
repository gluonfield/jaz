import { describe, expect, test } from 'bun:test'
import { readSessionMessageStream } from './streamProtocol'

function streamResponse(...events) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
  return Promise.resolve(new globalThis.Response(body, { status: 200 }))
}

async function rejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected promise to reject')
}

describe('readSessionMessageStream', () => {
  test('rejects acceptance when the server errors before durable acknowledgement', async () => {
    const stream = readSessionMessageStream(
      streamResponse({ type: 'error', error: 'message persistence failed' }, { type: 'done' }),
      () => {},
    )

    const [acceptanceError, finishedError] = await Promise.all([
      rejection(stream.accepted),
      rejection(stream.finished),
    ])
    expect(acceptanceError.message).toBe('message persistence failed')
    expect(finishedError.message).toBe('message persistence failed')
  })

  test('keeps acceptance resolved when the agent fails afterward', async () => {
    const stream = readSessionMessageStream(
      streamResponse({ type: 'accepted' }, { type: 'error', error: 'agent failed' }, { type: 'done' }),
      () => {},
    )

    const finishedError = await rejection(stream.finished)
    await stream.accepted
    expect(finishedError.message).toBe('agent failed')
  })

  test('reports the request received before the server accepts the message', async () => {
    const frames = Promise.withResolvers()
    const body = new globalThis.ReadableStream({
      async start(controller) {
        controller.enqueue(new globalThis.TextEncoder().encode(await frames.promise))
        controller.close()
      },
    })
    const stream = readSessionMessageStream(Promise.resolve(new globalThis.Response(body)), () => {})
    let accepted = false
    void stream.accepted.then(() => {
      accepted = true
    })

    await stream.received
    expect(accepted).toBe(false)
    frames.resolve('data: {"type":"accepted"}\n\ndata: {"type":"done"}\n\n')
    await stream.finished
    expect(accepted).toBe(true)
  })

  test('rejects reception with the reason the server refused the request', async () => {
    const stream = readSessionMessageStream(
      Promise.resolve(globalThis.Response.json({ error: 'message is required' }, { status: 400 })),
      () => {},
    )

    const errors = await Promise.all([stream.received, stream.accepted, stream.finished].map(rejection))
    expect(errors.map((error) => error.message)).toEqual(Array(3).fill('message is required'))
  })

  test('rejects a stream that closes without acknowledging the message', async () => {
    const stream = readSessionMessageStream(streamResponse({ type: 'done' }), () => {})

    const [acceptanceError, finishedError] = await Promise.all([
      rejection(stream.accepted),
      rejection(stream.finished),
    ])
    expect(acceptanceError.message).toBe('Message acknowledgement was not received.')
    expect(finishedError.message).toBe('Message acknowledgement was not received.')
  })
})
