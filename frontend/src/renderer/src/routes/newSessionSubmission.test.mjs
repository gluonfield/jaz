import { expect, test } from 'bun:test'

async function submission(parameters = '') {
  const worker = new globalThis.Worker(new globalThis.URL('./newSessionSubmission.worker.mjs', import.meta.url).href)
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data)
      worker.onerror = reject
      worker.postMessage(parameters)
    })
  } finally {
    worker.terminate()
  }
}

test('opens with the first prompt visible only after persisting it once', async () => {
  const result = await submission()

  expect(result).toEqual({
    beforeAcknowledgement: { route: '/new', settled: false },
    route: '/sessions/session-1',
    initialPrompt: {
      sessionId: 'session-1',
      baselineMessageSeq: 0,
      message: {
        role: 'user',
        content: 'inspect this',
        blocks: [
          { type: 'quote', text: 'evidence', comment: 'note' },
          { type: 'text', text: 'inspect this' },
          { type: 'attachment', id: 'attachment-1', name: 'evidence.txt' },
        ],
        validTimestamp: true,
      },
    },
    projectedBeforeHistory: [[1_000_000, 'inspect this']],
    projectedAfterHistory: [[1, 'inspect this']],
    requests: [
      { path: '/v1/threads', body: { idempotency_key: expect.any(String), client_message_id: expect.any(String), title: 'Inspect this' } },
      {
        path: '/v1/threads/session-1/turns',
        body: {
          mode: 'steer',
          client_request_id: expect.any(String),
          text: 'inspect this',
          contexts: [{ type: 'selection', text: 'evidence', comment: 'note' }],
          attachment_ids: ['attachment-1'],
          plan_requested: true,
          goal_requested: true,
        },
      },
    ],
  })
})

test('applies the new composer choice before submitting its first prompt', async () => {
  for (const fastMode of ['on', 'off']) {
    const result = await submission(`?fast=${fastMode}`)
    expect(result.beforeConfigAcknowledgement).toEqual({
      route: '/new',
      settled: false,
      requests: [
        { path: '/v1/threads', body: { idempotency_key: expect.any(String), client_message_id: expect.any(String), title: 'Inspect this' } },
        { path: '/v1/sessions/session-1/agent/config', body: { id: 'fast-mode', value: fastMode } },
      ],
    })
    expect(result.requests.map((request) => request.path)).toEqual([
      '/v1/threads', '/v1/sessions/session-1/agent/config', '/v1/threads/session-1/turns',
    ])
    expect(result.route).toBe('/sessions/session-1')
  }
})

test('a canonical queued first prompt reconciles with its saved client message ID', async () => {
  const result = await submission('?canonical=1')
  expect(result.requests.at(-1)).toMatchObject({
    path: '/v1/threads/session-1/turns',
    body: { text: 'inspect this', client_request_id: expect.any(String) },
  })
  expect(result.projectedBeforeHistory).toEqual([[1_000_000, 'inspect this']])
  expect(result.projectedAfterHistory).toEqual([[1, 'inspect this']])
})

test('an explicit worktree choice takes precedence over the Local project default', async () => {
  for (const worktree of ['on', 'off']) {
    const result = await submission(`?worktree=${worktree}`)
    expect(result.requests[0]).toEqual({
      path: '/v1/threads',
      body: { idempotency_key: expect.any(String), client_message_id: expect.any(String), title: 'Inspect this', space_id: 'project', worktree: worktree === 'on' },
    })
  }
})

test('a rejected initial setting prevents the first prompt and navigation', async () => {
  const result = await submission('?fast=on&reject=1')
  expect(result.route).toBe('/new')
  expect(result.settled).toBe(false)
  expect(result.error).toBe('Fast Mode is unavailable')
  expect(result.requests.map((request) => request.path)).toEqual([
    '/v1/threads', '/v1/sessions/session-1/agent/config',
  ])
})

test('an opening retry reuses the thread, request and scoped upload after a lost receipt', async () => {
  const { error, requests } = await submission('?retry=1')
  expect(error).toBe('lost response')
  expect(requests.map(({ path }) => path)).toEqual([
    '/v1/threads', '/v1/sessions/session-1/attachments', '/v1/threads/session-1/turns',
    '/v1/threads', '/v1/threads/session-1/turns',
  ])
  expect(requests[3].body).toEqual(requests[0].body)
  expect(requests[2].body.client_request_id).toBe(requests[0].body.idempotency_key)
  expect(requests[4].body).toEqual(requests[2].body)
  expect(requests[4].body.attachment_ids).toEqual(['upload-2'])
})
