import { afterEach, expect, test } from 'bun:test'
import { build } from 'bun'
import duplicateTurns from './testdata/duplicate-turn.json'
import { setTimeout as delay } from 'node:timers/promises'

const bundle = await build({ entrypoints: [new URL('./session.ts', import.meta.url).pathname], target: 'browser', format: 'cjs', define: { 'import.meta.env': '{}' } })
if (!bundle.success) {
  throw new AggregateError(bundle.logs)
}
const compiled = new Function('module', 'exports', await bundle.outputs[0].text())
const desktopBundle = await build({ entrypoints: [new URL('./desktop.ts', import.meta.url).pathname], target: 'browser', format: 'cjs', define: { 'import.meta.env': '{}' } })
if (!desktopBundle.success) {
  throw new AggregateError(desktopBundle.logs)
}
const compiledDesktop = new Function('module', 'exports', await desktopBundle.outputs[0].text())
const originals = new Map()
let session

function replace(name, value) {
  if (!originals.has(name)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  }
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

afterEach(async () => {
  session?.dispose()
  await delay(5)
  for (const [name, descriptor] of originals) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor)
    } else {
      delete globalThis[name]
    }
  }
  originals.clear()
})

async function fixture({ autoAck = true, history, lostResponse = false, rejectedInput = false, provider = 'openai', iceGatheringState = 'complete', settleMs = 10 } = {}) {
  const requests = []
  const wire = []
  const states = []
  const snapshot = history ?? { session: { id: 'thread', title: 'Prime', status: 'running', source_type: 'bot' }, messages: [], events: [], acp_state: 'running', acp_permissions: [], replay_cursor: 0 }
  const subscriptions = []
  let seq = snapshot.replay_cursor
  let userTurnId
  let turn = 0
  const track = { enabled: true, stop() {} }
  const media = { getTracks: () => [track], getAudioTracks: () => [track] }
  const channel = {
    readyState: 'open',
    send(data) {
      const event = JSON.parse(data)
      wire.push(event)
      if (autoAck && event.type.endsWith('context.append')) {
        queueMicrotask(() => channel.onmessage({ data: JSON.stringify({ type: event.type + 'ed', delegation_item_id: event.delegation_item_id }) }))
      }
    },
    close() {},
  }
  let nativeListener
  const native = {
    status: async () => ({ available: true }),
    start: async (id, options) => {
      const listener = nativeListener
      nativeListener = (data) => listener(id, data)
      wire.push({ type: 'native_start', options })
      return 'v=0\r\nanswer'
    },
    send: async (_id, data) => wire.push(JSON.parse(data)),
    result: async (_id, toolUseId, text, isError) => wire.push({ type: 'tool_result', toolUseId, text, isError }),
    close: async () => wire.push({ type: 'native_close' }),
    onEvent: (listener) => {
      nativeListener = listener
      return () => {
        nativeListener = undefined
      }
    },
  }
  replace('window', { location: { origin: 'http://voice.invalid' }, ...(provider === 'claude' ? { jaz: { claudeVoice: native, apiBaseUrl: 'https://voice.invalid' } } : {}) })
  replace('localStorage', { getItem: () => null })
  replace('navigator', { platform: 'MacIntel', mediaDevices: { getUserMedia: async () => media } })
  const outputs = []
  replace('Audio', class extends EventTarget {
    volume = 1
    muted = false
    constructor() {
      super()
      outputs.push(this)
    }
    play() {
      throw new Error('This test must never play audio')
    }
    pause() {}
  })
  replace('AudioContext', class {
    createAnalyser() {
      return {}
    }
    createMediaStreamSource() {
      return { connect() {} }
    }
    async resume() {}
    async close() {}
  })
  replace('RTCPeerConnection', class extends EventTarget {
    iceGatheringState = iceGatheringState
    createDataChannel() {
      if (provider === 'claude') {
        throw new Error('Claude must use its own signaling transport')
      }
      return channel
    }
    addTrack() {}
    async createOffer() {
      return { type: 'offer', sdp: 'v=0\r\noffer' }
    }
    async setLocalDescription(offer) {
      this.localDescription = offer
    }
    async setRemoteDescription() {
      if (provider !== 'claude') {
        queueMicrotask(() => channel.onmessage({ data: JSON.stringify({ type: 'session.started' }) }))
      }
    }
    close() {}
  })
  replace('fetch', async (url, init = {}) => {
    const path = new URL(url).pathname
    const body = init.body && JSON.parse(init.body)
    requests.push({ path, body })
    let value = {}
    if (path === '/v1/auth/check') {
      value = { ok: true }
    } else if (path.endsWith('/settings/voice')) {
      value = { agent: provider, provider, voice: provider === 'claude' ? 'buttery' : 'cove', providers: [{ id: provider, available: provider !== 'claude' }], voices: [provider === 'claude' ? 'buttery' : 'cove'] }
    } else if (path === '/v1/threads/thread/events') {
      return new Response(new ReadableStream({
        start(controller) {
          subscriptions.push(controller)
          init.signal.addEventListener('abort', () => controller.close())
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } })
    } else if (path === '/v1/threads/thread/messages') {
      value = structuredClone(snapshot)
    } else if (path.endsWith('/connect')) {
      value = provider === 'claude' ? { provider, instructions: 'Thread context: ' + body.context } : { provider, sdp: 'v=0\r\nanswer' }
    } else if (path.endsWith('/agent/input')) {
      if (rejectedInput) {
        rejectedInput = false
        return Response.json({ error: 'agent cannot accept this input' }, { status: 409 })
      }
      const context = body.contexts[0]
      snapshot.messages.push({ seq: snapshot.messages.length + 1, role: 'user', content: body.message, created_at: new Date().toISOString(), blocks: [{ type: 'voice_context', id: context.id, request_id: context.request_id }] })
      if (lostResponse) {
        lostResponse = false
        throw new TypeError('HTTP response lost after admission')
      }
    } else if (path.endsWith('/voice/transcript') || path.endsWith('/voice/diagnostics')) {
      return new Response(null, { status: 204 })
    } else {
      throw new Error(`Unexpected request: ${path}`)
    }
    return Response.json(value)
  })
  const module = { exports: {} }
  compiled(module, module.exports)
  const { VoiceSession } = module.exports
  const desktop = { exports: {} }
  compiledDesktop(desktop, desktop.exports)
  session = new VoiceSession('thread', (state) => states.push(state), () => {}, desktop.exports.createDesktopVoiceHost())
  session.start()
  await delay(settleMs)
  expect(states.at(-1)).toMatchObject({ phase: 'listening', error: '' })
  const emit = (event) => provider === 'claude' ? nativeListener?.(JSON.stringify(event)) : channel.onmessage({ data: JSON.stringify(event) })
  const speak = (text, id = `turn-${++turn}`) => {
    userTurnId = id
    emit({ type: 'turn.created', turn: { id, role: 'user' } })
    emit({ type: 'input_transcript.added', item: { text, user_bidi_turn_id: id } })
    emit({ type: 'turn.done', turn: { id, role: 'user', transcript: text } })
  }
  const agent = async (event) => {
    const record = { session_id: 'thread', at: new Date().toISOString(), seq: ++seq, ...event }
    snapshot.events.push(record)
    snapshot.replay_cursor = record.seq
    subscriptions.at(-1).enqueue(new TextEncoder().encode(`data: ${JSON.stringify(record)}\n\n`))
  }
  const texts = () => wire.map((event) => event.content?.[0]?.text ?? '').join('')
  const speakable = () => wire.filter((event) => event.channel === 'speakable').map((event) => event.content[0].text).join('')
  const delegate = (text, id = crypto.randomUUID(), turnId = userTurnId) => emit({ type: 'delegation.created', item: { id, user_bidi_turn_id: turnId, target: 'client', content: [{ type: 'input_text', text }] } })
  return { requests, wire, states, snapshot, channel, audio: outputs.at(-1), emit, speak, agent, texts, speakable, delegate }
}

const inputs = (f) => f.requests.filter((request) => request.path.endsWith('/agent/input'))

async function ask(f, id = 'question', text = 'Do you mean Hadrian?') {
  const permission = { id, session_id: 'thread', after_message_seq: f.snapshot.messages.at(-1)?.seq ?? 0, turn_started_at: '2026-10-21T10:00:00Z', status: 'pending', questions: [{ id: 'manufacturer', question: text }] }
  f.snapshot.acp_permissions = [permission]
  await f.agent({ type: 'permission_request', permission })
  return permission
}

async function teardown(f, permission, origin = 'turn_cleanup') {
  f.snapshot.acp_permissions = []
  f.snapshot.session.status = 'idle'
  f.snapshot.acp_state = 'idle'
  await f.agent({ type: 'acp', acp: { id: 'thread', state: 'idle', stop_reason: 'end_turn' } })
  await f.agent({ type: 'permission_response', permission: { ...permission, status: 'cancelled', origin } })
}

test('teardown precedes speech: raw reply is admitted without a waiter or provider delegation', async () => {
  const f = await fixture()
  await teardown(f, await ask(f))
  await f.agent({ type: 'room_message', room_message: { speaker: 'bot', bot_id: 'thread', text: 'I have the earlier task ready to continue.' } })
  f.speak('Yeah', 'late-reply')
  await delay(20)
  expect(inputs(f)).toHaveLength(1)
  expect(inputs(f)[0].body.message).toBe('Yeah')
  const context = inputs(f)[0].body.contexts[0]
  expect(context.request_id).toBe('late-reply')
  expect(context.text).toContain('Do you mean Hadrian?')
  expect(context.text).toContain('turn_cleanup')
  expect(context.text).toContain('2026-10-21T10:00:00Z')
  expect(context.text).toContain('User: Yeah')
  expect(context.text).toContain('I have the earlier task ready to continue.')
  expect(f.requests.some((request) => request.path.endsWith('/interactive-response'))).toBe(false)
  await f.agent({ type: 'room_message', room_message: { speaker: 'bot', bot_id: 'thread', text: 'I searched memory and asked for clarification.' } })
  expect(f.wire.filter((event) => event.channel === 'speakable').every((event) => event.type === 'session.context.append' && !event.delegation_item_id)).toBe(true)
  f.delegate('Yeah', 'actual-delegation', 'late-reply')
  await delay(10)
  expect(inputs(f)).toHaveLength(1)
  await f.agent({ type: 'room_message', room_message: { speaker: 'bot', bot_id: 'thread', text: 'Here is the later result.' } })
  expect(f.wire.some((event) => event.channel === 'speakable' && event.delegation_item_id === 'actual-delegation')).toBe(true)
})

test('a finalized native transcript without a start event retains its turn identity', async () => {
  const f = await fixture()
  await teardown(f, await ask(f))
  f.emit({ type: 'turn.done', turn: { id: 'final-only', role: 'user', transcript: 'Yeah' } })
  f.delegate('Yeah', 'real-item-1', 'final-only')
  f.delegate('Yeah', 'real-item-2', 'final-only')
  await delay(10)
  expect(inputs(f)).toHaveLength(1)
  expect(inputs(f)[0].body.contexts[0].request_id).toBe('final-only')
})

test.each(['Yeah', 'What is the time in London?', 'stop', 'Skip that question', 'I meant another company'])('pending and retained questions admit ordinary raw words: %s', async (text) => {
  for (const retained of [false, true]) {
    const f = await fixture()
    const permission = await ask(f)
    if (retained) {
      await teardown(f, permission)
    }
    f.speak(text)
    await delay(10)
    expect(inputs(f)).toHaveLength(1)
    expect(inputs(f)[0].body.message).toBe(text)
    expect(inputs(f)[0].body.contexts[0].text).toContain('Do you mean Hadrian?')
    expect(f.requests.some((request) => request.path.endsWith('/interactive-response'))).toBe(false)
    session.dispose()
  }
})

test('remount reconstructs cleanup or unknown origin; explicit Stop retires the question', async () => {
  for (const origin of ['turn_cleanup', 'unknown', 'user_stop', 'later_stop']) {
    const f = await fixture()
    await teardown(f, await ask(f), origin === 'later_stop' ? 'unknown' : origin)
    if (origin === 'later_stop') {
      await f.agent({ type: 'acp', acp: { id: 'thread', state: 'running', origin: 'user_stop' } })
      await f.agent({ type: 'acp', acp: { id: 'thread', state: 'idle' } })
    }
    session.dispose()
    const next = await fixture({ history: structuredClone(f.snapshot) })
    next.speak('Yeah')
    await delay(10)
    const stopped = origin === 'user_stop' || origin === 'later_stop'
    expect(inputs(next)).toHaveLength(stopped ? 0 : 1)
    if (!stopped) {
      expect(inputs(next)[0].body.contexts[0].text).toContain(origin)
    }
    session.dispose()
  }
})

test('capture freezes the original question before a newer question arrives', async () => {
  const f = await fixture()
  await ask(f)
  f.emit({ type: 'turn.created', turn: { id: 'old-reply', role: 'user' } })
  await ask(f, 'new-question', 'Delete the project?')
  f.emit({ type: 'turn.done', turn: { id: 'old-reply', role: 'user', transcript: 'Yeah' } })
  await delay(10)
  expect(inputs(f)[0].body.contexts[0].text).toContain('Do you mean Hadrian?')
  expect(inputs(f)[0].body.contexts[0].text).not.toContain('Delete the project?')
})

test('explicit answer, skip or a newer ordinary input consumes automatic eligibility', async () => {
  for (const resolution of ['answer', 'skip', 'new-input']) {
    const f = await fixture()
    const permission = await ask(f)
    if (resolution === 'new-input') {
      f.snapshot.messages.push({ seq: 1, role: 'user', content: 'another task', created_at: f.snapshot.events.at(-1).at })
      await f.agent({ type: 'session' })
      await delay(10)
    } else {
      f.snapshot.acp_permissions = []
      await f.agent({ type: 'permission_response', permission: { ...permission, status: 'selected', selected_option_id: 'answered', answers: resolution === 'skip' ? {} : { manufacturer: ['Yes'] } } })
    }
    f.speak('Yeah')
    await delay(10)
    expect(inputs(f)).toHaveLength(0)
    session.dispose()
  }
})

test.each([true, false])('one admission in either arrival order; delegation first: %s', async (first) => {
  const f = await fixture()
  await teardown(f, await ask(f))
  if (first) {
    f.delegate('A provider interpretation', 'item-1', 'same-turn')
  }
  f.speak('Yeah', 'same-turn')
  if (!first) {
    f.delegate('A provider interpretation', 'item-1', 'same-turn')
  }
  f.delegate('Yeah', 'item-2', 'same-turn')
  await delay(10)
  expect(inputs(f)).toHaveLength(1)
  expect(inputs(f)[0].body.contexts[0].request_id).toBe('same-turn')
  expect(inputs(f)[0].body.message).toBe('Yeah')
  f.speak('What changed?', 'new-turn')
  f.delegate('What changed?', 'item-3', 'new-turn')
  await delay(10)
  expect(inputs(f)).toHaveLength(2)
})

test('ambiguous HTTP retry preserves the admission identity and original context', async () => {
  const f = await fixture({ lostResponse: true })
  await teardown(f, await ask(f))
  f.speak('Yeah', 'retry-turn')
  await delay(20)
  expect(inputs(f)).toHaveLength(2)
  expect(inputs(f)[1].body).toEqual(inputs(f)[0].body)
  f.delegate('Yeah', 'real-route', 'retry-turn')
  await delay(10)
  expect(inputs(f)).toHaveLength(2)
})

test('an unadmitted reply leaves the question available for a newer user turn', async () => {
  const f = await fixture({ rejectedInput: true })
  await teardown(f, await ask(f))
  f.speak('Yeah', 'rejected-turn')
  await delay(10)
  expect(inputs(f)).toHaveLength(1)
  expect(f.snapshot.messages).toHaveLength(0)
  f.speak('Yeah', 'newer-turn')
  await delay(10)
  expect(inputs(f)).toHaveLength(2)
  expect(f.snapshot.messages).toHaveLength(1)
  expect(inputs(f)[1].body.contexts[0].request_id).toBe('newer-turn')
  expect(inputs(f)[1].body.contexts[0].text).toContain('Do you mean Hadrian?')
})

for (const assistantTranscript of [false, true]) {
  test(`public deltas and a metadata-only delegation admit immediately while a question is pending (${assistantTranscript ? 'with' : 'without'} intervening assistant transcript)`, async () => {
    const f = await fixture()
    await ask(f)
    f.emit({ type: 'session.input_transcript.delta', delta: 'Yeah', start_ms: 100 })
    f.emit({ type: 'session.delegation.created', offset_ms: 200, delegation: { id: 'public-first', target: 'client' } })
    await delay(10)
    expect(inputs(f)).toHaveLength(1)
    expect(inputs(f)[0].body.message).toBe('Yeah')
    expect(inputs(f)[0].body.contexts[0].request_id).toBe('public-first')
    expect(inputs(f)[0].body.contexts[0].text).toContain('Do you mean Hadrian?')
    if (assistantTranscript) {
      f.emit({ type: 'session.output_transcript.delta', delta: 'Understood', start_ms: 210 })
    }
    f.emit({ type: 'session.input_transcript.delta', delta: 'What is the time?', start_ms: 300 })
    f.emit({ type: 'session.delegation.created', offset_ms: 400, delegation: { id: 'public-second', target: 'client' } })
    f.emit({ type: 'session.delegation.created', offset_ms: 400, delegation: { id: 'public-second', target: 'client' } })
    await delay(10)
    expect(inputs(f)).toHaveLength(2)
    expect(inputs(f)[1].body.message).toBe('What is the time?')
    expect(inputs(f)[1].body.contexts[0].request_id).toBe('public-second')
  })
}

test('captured second delegation for one user turn is ignored after idle and late bot output is still forwarded', async () => {
  const f = await fixture()
  const text = duplicateTurns[0].item.content[0].text
  f.speak(text, duplicateTurns[0].item.user_bidi_turn_id)
  f.emit(duplicateTurns[0])
  await delay(10)
  const answer = 'I only searched memory and asked a clarification. I had not started a research thread.'
  await f.agent({ type: 'room_message', room_message: { speaker: 'bot', bot_id: 'thread', text: answer } })
  await delay(10)
  f.snapshot.session.status = 'idle'
  f.snapshot.acp_state = 'idle'
  await f.agent({ type: 'acp', acp: { id: 'thread', state: 'idle' } })
  await delay(10)
  f.emit(duplicateTurns[1])
  await delay(10)
  expect(f.requests.filter((request) => request.path.endsWith('/agent/input'))).toHaveLength(1)
  expect(f.texts()).not.toContain('finished without a written answer')
  await f.agent({ type: 'room_message', seq: 7, room_message: { speaker: 'bot', bot_id: 'thread', text: answer } })
  await delay(10)
  expect(f.speakable().match(/I only searched memory/g)).toHaveLength(2)
  await f.agent({ type: 'acp', seq: 8, acp: { id: 'thread', state: 'idle' } })
  await delay(10)
  expect(f.speakable().match(/I only searched memory/g)).toHaveLength(2)
  // The same words in a genuinely new turn must still be admitted.
  f.speak(text, 'different-user-turn')
  f.emit({ ...duplicateTurns[1], item: { ...duplicateTurns[1].item, user_bidi_turn_id: 'different-user-turn' } })
  await delay(10)
  expect(f.requests.filter((request) => request.path.endsWith('/agent/input'))).toHaveLength(2)
})

test('OAuth acknowledgments correlate by delegation with one append in flight, even across out-of-order items', async () => {
  const f = await fixture({ autoAck: false })
  f.speak('Check memory')
  f.delegate('Check memory', 'first')
  await delay(10)
  f.speak('Check the tools too')
  f.delegate('Check the tools too', 'second')
  await delay(10)
  const first = f.wire.find((event) => event.delegation_item_id === 'first')
  const second = f.wire.find((event) => event.delegation_item_id === 'second')
  expect(f.wire.filter((event) => event.delegation_item_id === 'first')).toHaveLength(1)
  expect(f.wire.filter((event) => event.delegation_item_id === 'second')).toHaveLength(1)
  f.emit({ type: 'delegation.context.appended', delegation_item_id: 'second', start_ms: 100, end_ms: 200 })
  f.emit({ type: 'delegation.context.appended', delegation_item_id: 'first', start_ms: 200, end_ms: 300 })
  await delay(300)
  const records = f.requests.filter((request) => request.path.endsWith('/voice/diagnostics')).flatMap((request) => request.body)
  const acks = records.filter((record) => record.stage === 'append_ack')
  expect(acks.map((record) => record.event_id)).toEqual([second.event_id, first.event_id])
  expect(acks.map((record) => record.request_id)).toEqual(['second', 'first'])
})

test('a disconnected result channel reports delivery failure once and keeps the reply in chat', async () => {
  const f = await fixture()
  f.speak('Check memory')
  f.delegate('Check memory', 'first')
  await delay(10)
  f.channel.readyState = 'closed'
  await f.agent({ type: 'room_message', room_message: { speaker: 'bot', bot_id: 'thread', text: 'Only memory_search was called.' } })
  await delay(10)
  expect(f.states.filter((state) => state.phase === 'error')).toHaveLength(1)
  expect(f.states.at(-1).error).toContain('remains available in the chat')
  expect(f.snapshot.events.at(-1).room_message.text).toBe('Only memory_search was called.')
})

test('Claude voice accepts native model resolution, delegates once and reads the real agent result', async () => {
  const f = await fixture({ provider: 'claude' })
  f.emit({ type: 'transcript_interim', text: 'Find the blue file' })
  f.emit({ type: 'transcript_interim', text: 'Find the green file' })
  f.emit({ type: 'message_complete', data: { sender: 'human', message_uuid: 'human-1', content: [{ type: 'text', text: 'Find the green file' }] } })
  const tool = () => {
    f.emit({ type: 'message_sse', event: { type: 'message_start', data: { message: { uuid: 'assistant-1', parent_uuid: 'human-1', model: 'fixture-opus-resolved' } } } })
    f.emit({ type: 'message_sse', event: { type: 'content_block_start', data: { index: 0, content_block: { type: 'tool_use', id: 'tool-1', name: 'jaz_agent', input: {} } } } })
    f.emit({ type: 'message_sse', event: { type: 'content_block_delta', data: { index: 0, delta: { partial_json: '{"request":"Find the green file"}' } } } })
    f.emit({ type: 'message_sse', event: { type: 'content_block_stop', data: { index: 0 } } })
  }
  tool()
  await delay(30)
  tool()
  await delay(10)
  expect(inputs(f)).toHaveLength(1)
  expect(inputs(f)[0].body.message).toBe('Find the green file')
  expect(f.states.at(-1).transcript.filter((line) => line.role === 'user').map((line) => line.text)).toEqual(['Find the green file'])
  expect(f.wire.filter((event) => event.type === 'tool_result')).toHaveLength(1)
  await f.agent({ type: 'room_message', room_message: { speaker: 'bot', bot_id: 'thread', text: 'The file is notes/green.md.' } })
  await f.agent({ type: 'acp', acp: { id: 'thread', state: 'idle', stop_reason: 'end_turn' } })
  await delay(30)
  expect(f.wire.some((event) => event.type === 'user_message' && event.data.kind === 'observation' && event.data.respond && event.data.text.includes('notes/green.md'))).toBe(true)
})

test('voice connect proceeds after bounded fast ICE when gathering does not complete', async () => {
  const startedAt = Date.now()
  const f = await fixture({ iceGatheringState: 'gathering', settleMs: 250 })
  const elapsedMs = Date.now() - startedAt
  expect(f.states.at(-1).phase).toBe('listening')
  expect(elapsedMs).toBeGreaterThanOrEqual(140)
  expect(elapsedMs).toBeLessThan(2000)
})

test('barge-in smoothly ducks playback across FramelessBidi orderings and restores on new assistant speech', async () => {
  const f = await fixture()
  async function waitForVolume(target) {
    for (let i = 0; i < 50 && f.audio.volume !== target; i++) {
      await delay(5)
    }
    expect(f.audio.volume).toBe(target)
  }

  // Ordering 1: input_transcript.added arrives before turn.done(assistant) and turn.created(user).
  f.emit({ type: 'turn.created', turn: { id: 'a1', role: 'assistant' } })
  f.emit({ type: 'output_transcript.added', item: { text: 'Let me explain everything' } })
  f.emit({ type: 'input_transcript.added', item: { text: 'Wait', user_bidi_turn_id: 'u1' } })
  await waitForVolume(0)

  // Late partial for the interrupted assistant message must not prematurely restore playback.
  f.emit({ type: 'output_transcript.added', item: { text: ' in detail' } })
  await delay(30)
  expect(f.audio.volume).toBe(0)

  f.emit({ type: 'turn.done', turn: { id: 'a1', role: 'assistant', transcript: 'Let me explain everything' } })
  f.emit({ type: 'turn.created', turn: { id: 'u1', role: 'user' } })
  f.emit({ type: 'turn.done', turn: { id: 'u1', role: 'user', transcript: 'Wait' } })

  // New assistant turn smoothly restores volume back to 1.
  f.emit({ type: 'turn.created', turn: { id: 'a2', role: 'assistant' } })
  await waitForVolume(1)

  // Ordering 2: turn.done(assistant) arrives right before turn.created(user) with no prior user partial.
  f.emit({ type: 'turn.done', turn: { id: 'a2', role: 'assistant', transcript: 'Sure' } })
  f.emit({ type: 'turn.created', turn: { id: 'u2', role: 'user' } })
  await waitForVolume(0)

  // Dispose flushes diagnostics; verify barge_in_started fired exactly twice (no double-trigger).
  session.dispose()
  await delay(10)
  const stages = f.requests
    .filter((req) => req.path.endsWith('/voice/diagnostics'))
    .flatMap((req) => req.body)
    .map((rec) => rec.stage)
  expect(stages.filter((stage) => stage === 'barge_in_started')).toHaveLength(2)
})
