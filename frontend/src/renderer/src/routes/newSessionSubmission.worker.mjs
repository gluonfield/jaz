const storage = {
  getItem: (key) => key === 'jaz.telemetry.enabled' ? 'false' : null,
  removeItem: () => {},
  setItem: () => {},
}
globalThis.window = { jaz: undefined, location: { origin: 'http://localhost' }, localStorage: storage }
globalThis.localStorage = storage

globalThis.onmessage = async (event) => {
  const requests = []
  const started = Promise.withResolvers()
  const durable = Promise.withResolvers()
  const parameters = new globalThis.URLSearchParams(event.data)
  const fastMode = parameters.get('fast')
  const worktree = parameters.get('worktree')
  const configStarted = Promise.withResolvers()
  const configured = Promise.withResolvers()

  globalThis.fetch = async (input, init) => {
    const url = new globalThis.URL(String(input))
    if (url.pathname === '/v1/sessions/session-1/attachments') {
      requests.push({ path: url.pathname })
      return globalThis.Response.json({ id: 'upload-' + requests.length, name: 'file.txt' })
    }
    const body = JSON.parse(String(init?.body ?? '{}'))
    requests.push({ path: url.pathname, body })
    if (url.pathname === '/v1/threads') {
      return globalThis.Response.json({ id: 'session-1', slug: 'thread' })
    }
    if (url.pathname === '/v1/sessions/session-1/agent/config') {
      configStarted.resolve()
      await configured.promise
      return parameters.has('reject')
        ? globalThis.Response.json({ error: 'Fast Mode is unavailable' }, { status: 409 })
        : new globalThis.Response(null, { status: 204 })
    }
    if (url.pathname === '/v1/threads/session-1/turns') {
      if (parameters.has('retry') && requests.filter((r) => r.path.endsWith('/turns')).length === 1) {
        return globalThis.Response.json({ error: 'lost response' }, { status: 504 })
      }
      started.resolve()
      await durable.promise
      return globalThis.Response.json({ id: 'session-1' })
    }
    throw new Error(`unexpected request ${url.pathname}`)
  }

  const { submitNewSession } = await import('./-newSessionSubmission')
  if (parameters.has('canonical')) {
    const { setApiServerMode } = await import('../lib/api/client')
    setApiServerMode('local', { queue_mutations: true })
  }
  if (parameters.has('retry')) {
    const attempt = { current: undefined }
    const file = new globalThis.File(['hello'], 'file.txt', { type: 'text/plain' })
    const submit = () => submitNewSession({}, 'opening', { files: [file] }, () => {}, attempt)
    durable.resolve()
    const error = await submit().catch((cause) => cause.message)
    await submit()
    globalThis.postMessage({ error, requests })
    return
  }
  let route = '/new'
  let settled = false
  let initialPrompt
  let error
  const pending = submitNewSession(
    {
      title: 'Inspect this',
      ...(fastMode ? { config_options: { 'fast-mode': fastMode } } : {}),
      ...(worktree === null ? {} : { space_id: 'project', worktree: worktree === 'on' }),
    },
    ' inspect this ',
    {
      planRequested: true,
      goalRequested: true,
      attachments: [{ id: 'attachment-1', name: 'evidence.txt' }],
      contexts: [{ id: 'selection-1', type: 'selection', text: ' evidence ', comment: ' note ' }],
    },
    (prompt) => {
      route = `/sessions/${prompt.sessionId}`
      initialPrompt = prompt
    },
  ).then(() => {
    settled = true
  }).catch((failure) => {
    error = failure.message
  })

  let beforeConfigAcknowledgement
  if (fastMode) {
    await configStarted.promise
    await new Promise((resolve) => globalThis.setTimeout(resolve, 0))
    beforeConfigAcknowledgement = { route, settled, requests: [...requests] }
    configured.resolve()
  }
  if (parameters.has('reject')) {
    await pending
    globalThis.postMessage({ route, settled, error, requests, beforeConfigAcknowledgement })
  } else {
    await started.promise
    const beforeAcknowledgement = { route, settled }
    durable.resolve()
    await pending
    const { created_at, ...displayMessage } = initialPrompt.message
    const { outboxTranscript } = await import('../lib/outbox')
    const projected = (history) => outboxTranscript(history, [{ ...initialPrompt, state: 'delivered' }])
      .messages.map((message) => [message.seq, message.content])
    const projectedBeforeHistory = projected([])
    const clientMessageId = requests.find(({ path }) => path.endsWith('/turns'))?.body.client_request_id
    const projectedAfterHistory = projected([{ ...initialPrompt.message, client_message_id: clientMessageId, seq: 1, from_user: true }])
    globalThis.postMessage({
      beforeAcknowledgement,
      route,
      initialPrompt: {
        sessionId: initialPrompt.sessionId,
        baselineMessageSeq: initialPrompt.baselineMessageSeq,
        message: {
          ...displayMessage,
          validTimestamp: !Number.isNaN(Date.parse(created_at)),
        },
      },
      projectedBeforeHistory,
      projectedAfterHistory,
      requests,
      ...(fastMode ? { beforeConfigAcknowledgement } : {}),
    })
  }
}
