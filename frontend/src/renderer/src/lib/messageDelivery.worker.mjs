import { QueryClient } from '@tanstack/react-query'

const storage = {
  getItem: (key) => key === 'jaz.telemetry.enabled' ? 'false' : null,
  removeItem: () => {},
  setItem: () => {},
}
globalThis.window = { jaz: undefined, location: { origin: 'http://localhost' }, localStorage: storage }
globalThis.localStorage = storage

const { deliverMessage, newOutboxSend } = await import('./messageDelivery')
const { outbox, outboxTranscript } = await import('./outbox')
const { sessionMessagesQuery } = await import('./api/sessions')

// A thread's server: it answers a send at once, saves the message when its
// agent has started, and serves the history it has saved by then.
const saved = [{ seq: 1, role: 'assistant', content: 'ready', blocks: [], created_at: '2026-11-28T06:00:00Z' }]
const turns = []
let historyDown = false
let historyClip = 0
let refuse = ''
let queueTurns = false
let delayCloudPersist = false
let loseAcknowledgement = false
let turnError = ''
const sentContexts = []
let accepting = Promise.resolve()
let agentStart = Promise.resolve('')
const page = () => ({
  session: { id: 'thread', runtime: 'acp', status: 'running' },
  messages: saved.slice(0, saved.length - historyClip),
  events: [],
  has_earlier: false,
  history_revision: 1,
  latest_event_seq: 0,
})
const accept = (content, client_message_id) => saved.push({
  seq: saved.length + 1, role: 'user', from_user: true, content, client_message_id, blocks: [], created_at: new Date().toISOString(),
})
globalThis.fetch = async (input, init) => {
  const { pathname } = new globalThis.URL(String(input))
  if (pathname === '/v1/sessions/thread/messages') {
    return historyDown ? globalThis.Response.json({ error: 'unavailable' }, { status: 503 }) : globalThis.Response.json(page())
  }
  const body = JSON.parse(String(init.body))
  const hold = accepting
  await Promise.race([hold, new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))])
  if (refuse) return globalThis.Response.json({ error: refuse }, { status: 400 })
  if (body.contexts?.length) sentContexts.push(body.contexts)
  if (pathname === '/v1/sessions/thread/messages:stream') {
    const start = agentStart
    return new globalThis.Response(new globalThis.ReadableStream({
      async start(controller) {
        const error = await start
        if (!error && body.message !== '/compact') accept(body.message, body.client_request_id)
        if (loseAcknowledgement) {
          controller.close()
          return
        }
        const event = error ? { type: 'error', error } : { type: 'accepted', transcript_omitted: body.message === '/compact' }
        const terminal = turnError ? { type: 'error', error: turnError } : { type: 'done' }
        controller.enqueue(new globalThis.TextEncoder().encode(`data: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify(terminal)}\n\n`))
        controller.close()
      },
    }))
  }
  if (pathname === '/v1/threads/thread/turns') {
    const replayed = turns.includes(body.client_request_id)
    if (!replayed) {
      turns.push(body.client_request_id)
      // A turn sent while another runs waits its turn, with no row until then.
      if (!queueTurns && !delayCloudPersist) accept(body.text, body.client_request_id)
    }
    if (loseAcknowledgement) return globalThis.Response.json({ error: 'gateway timeout' }, { status: 504 })
    return globalThis.Response.json({ turn: { id: 'turn', thread_id: 'thread', status: 'queued' }, replayed, queued: queueTurns })
  }
  throw new Error(`unexpected request ${pathname}`)
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const history = sessionMessagesQuery('thread')
await queryClient.fetchQuery(history)
const loaded = () => queryClient.getQueryData(history.queryKey).messages
const send = (text, cloudRunId) => {
  const controller = new globalThis.AbortController()
  const entry = newOutboxSend(text, {}, loaded().at(-1).seq)
  return { controller, id: entry.id, ...deliver(entry, controller, cloudRunId) }
}
const deliver = (entry, controller = new globalThis.AbortController(), cloudRunId) =>
  deliverMessage({ queryClient, sessionId: 'thread', entry, cloudRunId, signal: controller.signal, onEvent: () => {} })
const view = () => outboxTranscript(loaded(), outbox('thread')).messages.map((message) =>
  message.delivery ? `${message.content} (${message.delivery.state})` : message.content)
const tick = () => new Promise((resolve) => globalThis.setTimeout(resolve, 0))
const steps = {}

// Two sends while the agent is still starting: neither is accepted yet.
let release = Promise.withResolvers()
accepting = release.promise
const first = send('do the report')
const second = send('and email it')
await tick()
steps.bothWaiting = view()
release.resolve()
await Promise.all([first.settled, second.settled])
steps.bothSaved = view()
steps.outboxAfterSave = outbox('thread').map((entry) => entry.state)

// Accepted, but the history reload fails: the message must not go with it.
historyDown = true
const third = send('one more thing')
await third.settled
steps.acceptedWhileHistoryDown = view()
steps.outboxWhileHistoryDown = outbox('thread').map((entry) => entry.state)
historyDown = false
await queryClient.refetchQueries(history)
steps.afterHistoryReturns = view()
steps.settledAfterHistoryReturns = outboxTranscript(loaded(), outbox('thread')).settled.length

// Refused before it is accepted, then sent again.
refuse = 'agent did not start'
const fourth = send('try this')
await fourth.settled
steps.refusedOutcome = await fourth.acceptance
steps.refused = view()
steps.refusedError = outbox('thread').find((entry) => entry.id === fourth.id).error
steps.savedAfterRefusal = saved.filter((message) => message.content === 'try this').length
refuse = ''
await deliver(outbox('thread').find((entry) => entry.id === fourth.id)).settled
steps.retried = view()
steps.savedAfterRetry = saved.filter((message) => message.content === 'try this').length

// Stopped before it is accepted: kept as not sent, never dropped.
release = Promise.withResolvers()
accepting = release.promise
const fifth = send('stop me')
await tick()
fifth.controller.abort()
await fifth.settled
steps.stopped = view().at(-1)
accepting = Promise.resolve()

// Answered at once while the agent is still starting: the server has the
// message, so it no longer reads as sending, and a start that fails refuses it.
const starting = Promise.withResolvers()
agentStart = starting.promise
const waking = send('wake the agent')
await tick()
steps.agentStarting = view().at(-1)
starting.resolve('agent did not start')
await waking.settled
steps.agentStartFailed = view().at(-1)
agentStart = Promise.resolve('')
await deliver(outbox('thread').find((entry) => entry.id === waking.id)).settled
steps.agentStarted = view().filter((content) => content.startsWith('wake the agent'))

// Cloud: the retry of a turn whose answer was lost is a replay, not a second turn.
const sixth = send('cloud turn', 'run')
await sixth.settled
await deliver({ ...newOutboxSend('cloud turn', {}, loaded().at(-1).seq), id: sixth.id }, undefined, 'run').settled
steps.cloudTurns = turns.length
steps.cloudSaved = saved.filter((message) => message.content === 'cloud turn').length

// Cloud, sent while the bot works: accepted and queued, so freshly loaded
// history has no row for it until the running turn ends.
queueTurns = true
const seventh = send('while you work', 'run')
await seventh.settled
steps.queuedBehindRunningTurn = view().at(-1)
accept('while you work', seventh.id)
await queryClient.refetchQueries(history)
steps.queuedTurnStarted = view().filter((content) => content === 'while you work').length
steps.queuedTurnSettled = outboxTranscript(loaded(), outbox('thread')).settled.includes(seventh.id)

// Cloud, immediate refetch returns before user_message is persisted/mirrored:
// the sent message must stay visible until the server row lands, never vanish.
queueTurns = false
delayCloudPersist = true
const delayed = send('cloud async persist', 'run')
await delayed.settled
steps.cloudPendingBeforePersist = view().at(-1)
accept('cloud async persist', delayed.id)
await queryClient.refetchQueries(history)
steps.cloudPersistedSettled = outboxTranscript(loaded(), outbox('thread')).settled.includes(delayed.id)
delayCloudPersist = false

// A reply names the message it answers to a Local agent and a Cloud turn alike.
const answered = { type: 'reply', id: 'm2', role: 'assistant', text: 'the report' }
for (const run of [undefined, 'run']) {
  await deliver(newOutboxSend(`reply ${run ?? 'local'}`, { contexts: [answered] }, loaded().at(-1).seq), undefined, run).settled
}
steps.replyContexts = sentContexts

// A command the server keeps no row for leaves once history has reloaded.
const eighth = send('/compact')
await eighth.settled
steps.commandLeft = !outbox('thread').some((entry) => entry.id === eighth.id)

historyClip = 1
const clipped = send('saved outside the loaded page')
await clipped.settled
steps.clippedLocalVisible = view().at(-1)
historyClip = 0
await queryClient.refetchQueries(history)
steps.clippedLocalSettled = outboxTranscript(loaded(), outbox('thread')).settled.includes(clipped.id)

// Local: the message is committed but the POST stream closes before accepted.
loseAcknowledgement = true
const lostLocal = send('local acknowledgement lost')
steps.localStreamRecovered = (await lostLocal.settled) === undefined
steps.localAcceptedFromHistory = await lostLocal.acceptance
steps.localAfterLostAcknowledgement = view().filter((content) => content.startsWith('local acknowledgement lost'))

// Cloud: the gateway times out and the committed row has yet to reach history.
historyClip = 1
const lostCloud = send('cloud acknowledgement lost', 'run')
await lostCloud.settled
steps.cloudInitiallyUnconfirmed = await lostCloud.acceptance === 'unconfirmed' && view().at(-1) === 'cloud acknowledgement lost (failed)'
loseAcknowledgement = false
historyClip = 0
await queryClient.refetchQueries(history)
steps.cloudAfterLostAcknowledgement = view().filter((content) => content.startsWith('cloud acknowledgement lost'))
steps.cloudLostAcknowledgementSettled = outboxTranscript(loaded(), outbox('thread')).settled.includes(lostCloud.id)

turnError = 'agent failed after accepting'
const failedTurn = send('run with a provider failure')
steps.acknowledgedTurnError = await failedTurn.settled
steps.acknowledgedTurnOutcome = await failedTurn.acceptance
steps.acknowledgedTurnMessage = view().filter((content) => content.startsWith('run with a provider failure'))

queryClient.clear()
globalThis.postMessage(steps)
