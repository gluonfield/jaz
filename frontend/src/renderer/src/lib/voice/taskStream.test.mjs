import { describe, expect, test } from 'bun:test'
import { setTimeout as delay } from 'node:timers/promises'
import { VoiceTaskStream } from './taskStream'
import disk from './testdata/disk-answer.json'
import voiceTailGolden from '../../../../../../protocol/testdata/voice-tail.json'

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const tick = () => delay(0)
const { structuredClone } = globalThis
const fixture = () => {
  const sent = []
  const states = []
  let emit
  let connection
  let reads = 0
  let closed = false
  let read = async () => ({ ...structuredClone(disk), events: [], latest_event_seq: 0 })
  const stream = new VoiceTaskStream({
    read: () => {
      reads += 1
      return read()
    },
    subscribe: (_after, onEvent, onConnection) => {
      emit = onEvent
      connection = onConnection
      return () => {
        closed = true
      }
    },
  }, disk.messages[0].blocks.find((block) => block.type === 'voice_context').id,
  (text, speak, id) => sent.push({ text, speak, id }),
  (activity, error) => states.push({ activity, error }))
  const task = () => {
    const context = disk.messages[0].blocks.find((block) => block.type === 'voice_context')
    return { id: context.request_id, callId: context.id }
  }
  return { stream, sent, states, task,
    emit: (event) => emit(structuredClone(event)),
    connect: (ready) => connection(ready),
    setRead: (next) => {
      read = next
    },
    reads: () => reads,
    closed: () => closed,
  }
}

describe('voice consumes the existing agent event stream', () => {
  test('45 seconds of unchanged work stays quiet and a result forwards before 30 more seconds of work', async () => {
    const originalSet = globalThis.setTimeout
    const originalClear = globalThis.clearTimeout
    const timers = new Map()
    let time = 0
    let timerID = 0
    globalThis.setTimeout = (callback, ms) => {
      timers.set(++timerID, { callback, at: time + ms })
      return timerID
    }
    globalThis.clearTimeout = (id) => timers.delete(id)
    const advance = (ms) => {
      const end = time + ms
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
        if (!next || next[1].at > end) {
          break
        }
        time = next[1].at
        timers.delete(next[0])
        next[1].callback()
      }
      time = end
    }
    const f = fixture()
    f.setRead(async () => ({ ...structuredClone(disk), session: { ...disk.session, source_type: 'bot' }, events: [], latest_event_seq: 0 }))
    try {
      await f.stream.context()
      f.stream.start()
      f.stream.follow(f.task())
      await f.stream.refresh()
      const before = [...f.sent]
      advance(45000)
      expect(f.sent).toEqual(before)
      f.emit({ seq: 100, session_id: disk.session.id, type: 'room_message', at: disk.events.at(-1).at,
        room_message: { speaker: 'bot', bot_id: disk.session.id, text: 'Memory search and a clarification; no research thread yet.' } })
      expect(f.sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['Memory search and a clarification; no research thread yet.'])
      expect(time).toBe(45000)
      expect(f.states.at(-1).activity).toBe('working')
      const forwarded = [...f.sent]
      advance(30000)
      expect(f.sent).toEqual(forwarded)
      expect(f.states.at(-1).activity).toBe('working')
      f.emit({ ...disk.events.at(-1), seq: 101 })
      expect(f.sent.filter((item) => item.speak)).toHaveLength(1)
      expect(f.states.at(-1).activity).toBe(null)
    } finally {
      f.stream.stop()
      globalThis.setTimeout = originalSet
      globalThis.clearTimeout = originalClear
    }
  })

  test('a bot rename updates voice identity during work without restarting or repeating it', async () => {
    const f = fixture()
    const snapshot = structuredClone(disk)
    snapshot.events = []
    snapshot.latest_event_seq = 0
    snapshot.session.source_type = 'bot'
    snapshot.session.title = 'Prime'
    f.setRead(async () => structuredClone(snapshot))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const before = f.sent.length
    snapshot.session.title = 'CAS soft'
    f.emit({ session_id: snapshot.session.id, type: 'session' })
    await f.stream.refresh()
    expect(f.sent.slice(before)).toEqual([{
      text: 'Current chat identity: the user renamed you to "CAS soft". This is now your own name.',
      speak: false,
      id: undefined,
    }])
    expect(f.closed()).toBe(false)
    expect(f.states.at(-1).activity).toBe('working')
    await f.stream.refresh()
    expect(f.sent.length).toBe(before + 1)
    snapshot.session.title = 'Prime again'
    await f.stream.refresh()
    expect(f.sent.at(-1).text).toContain('"Prime again"')
    f.stream.stop()
  })

  test('renaming an ordinary thread does not rename the voice assistant', async () => {
    const f = fixture()
    const snapshot = structuredClone(disk)
    snapshot.session.source_type = ''
    snapshot.session.title = 'Old topic'
    f.setRead(async () => structuredClone(snapshot))
    await f.stream.context()
    f.stream.start()
    snapshot.session.title = 'New topic'
    f.emit({ session_id: snapshot.session.id, type: 'session' })
    await f.stream.refresh()
    expect(f.sent.some(({ text }) => text.startsWith('Current chat identity:'))).toBe(false)
    f.stream.stop()
  })

  test('tool changes preserve activity without feeding repeated working messages to voice', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const initial = [...f.sent]
    const event = disk.events[0]
    for (let index = 0; index < 6; index += 1) {
      f.emit({ ...event, seq: 100 + index, type: 'acp_tool', content: undefined,
        projection_key: `tool:${index}`, projection_op: 'replace',
        acp: { ...event.acp, tool_calls: [{ id: String(index), title: `Check ${index}`, status: 'completed' }] },
      })
    }
    await f.stream.refresh()
    expect(f.sent.filter((item) => !item.text.startsWith('Recorded agent tool calls:'))).toEqual(initial)
    expect(f.sent.at(-1).text).toContain('Check 5: completed')
    expect(f.sent.every((item) => !item.speak)).toBe(true)
    expect(f.states.at(-1)).toEqual({ activity: 'working', error: '' })
    f.stream.stop()
  })

  test('a sentence at end of message and an unpunctuated tail stream without waiting for more output', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const event = disk.events.findLast((event) => event.type === 'acp_message')
    const sentence = 'The price range was an estimate, not a supplier quote.'
    f.emit({ ...event, content: sentence })
    await delay(250)
    expect(f.sent.filter((item) => item.speak).map((item) => item.text).join('')).toBe(sentence)
    f.emit({ ...event, seq: event.seq + 1, content: ' The verified price is' })
    await delay(250)
    expect(f.sent.filter((item) => item.speak).map((item) => item.text).join('')).toBe(`${sentence} The verified price is`)
    expect(f.states.at(-1).activity).toBe('working')
    f.stream.stop()
  })

  test('continuous deltas flush in batches and stopping discards the pending batch', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const event = disk.events.findLast((event) => event.type === 'acp_message')
    const parts = ['The disk ', 'has forty-two ', 'gigabytes free']
    for (const [index, content] of parts.entries()) {
      f.emit({ ...event, seq: 100 + index, content })
      await delay(80)
    }
    expect(f.sent.filter((item) => item.speak).map((item) => item.text)).toEqual([parts.join('')])
    f.emit({ ...event, seq: 103, content: ' out of one terabyte.' })
    f.stream.stop()
    const count = f.sent.length
    await delay(250)
    expect(f.sent).toHaveLength(count)
  })

  test('streaming text publishes activity transitions without republishing each token', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    expect(f.states).toEqual([{ activity: 'working', error: '' }])
    await f.stream.refresh()
    f.states.length = 0
    const event = disk.events[0]
    for (let seq = event.seq; seq < event.seq + 30; seq += 1) {
      f.emit({ ...event, seq, type: 'acp_thought', content: 'Thinking', projection_key: 'thought' })
    }
    expect(f.states).toEqual([{ activity: 'thinking', error: '' }])
    f.connect(false)
    f.connect(false)
    expect(f.states).toHaveLength(2)
    expect(f.states.at(-1).error).toContain('Reconnecting')
    await f.stream.refresh()
    expect(f.states).toHaveLength(3)
    expect(f.states.at(-1)).toEqual({ activity: 'thinking', error: '' })
    f.stream.stop()
  })

  test('the current root task switches thinking to working while reasoning stays out of spoken context', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const event = disk.events[0]
    const thought = { ...event, type: 'acp_thought', content: 'Private reasoning', projection_key: 'thought' }
    const tool = { ...event, seq: event.seq + 1, type: 'acp_tool', projection_key: 'tool', content: undefined }
    f.emit(thought)
    expect(f.states.at(-1).activity).toBe('thinking')
    f.emit({ ...tool, acp: { ...tool.acp, id: 'child', parent_id: disk.session.id } })
    expect(f.states.at(-1).activity).toBe('thinking')
    f.emit(tool)
    expect(f.states.at(-1).activity).toBe('working')
    f.emit(disk.events.findLast((event) => event.type === 'acp'))
    expect(f.states.at(-1).activity).toBe(null)
    expect(f.sent.some((item) => item.text.includes(thought.content))).toBe(false)
    f.stream.stop()
  })

  test('the real disk answer reaches voice before idle, without polling or speaking it twice', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const reads = f.reads()
    const final = disk.events.findLast((event) => event.type === 'acp_message')
    const terminal = disk.events.findLast((event) => event.type === 'acp')
    f.emit(final)
    await delay(250)
    expect(f.sent.filter((item) => item.speak).map((item) => item.text).join('')).toContain('42 GB free')
    expect(f.states.at(-1).activity).toBe('working')
    expect(f.reads()).toBe(reads)
    f.emit(terminal)
    f.emit(final)
    await tick()
    expect(f.sent.filter((item) => item.speak).map((item) => item.text).join('')).toBe(final.content)
    expect(f.states.at(-1).activity).toBe(null)
    expect(f.reads()).toBe(reads + 1)
    f.stream.stop()
    expect(f.closed()).toBe(true)
  })

  test('a snapshot in flight cannot discard newer streamed text or inspect a newly admitted task', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    const old = deferred()
    const current = deferred()
    f.setRead(() => old.promise)
    const refreshing = f.stream.refresh()
    f.stream.follow(f.task())
    f.setRead(() => current.promise)
    const final = disk.events.findLast((event) => event.type === 'acp_message')
    const terminal = disk.events.findLast((event) => event.type === 'acp')
    f.emit(final)
    f.emit(terminal)
    old.resolve({ ...structuredClone(disk), session: { ...disk.session, status: 'idle' }, messages: [], events: [], latest_event_seq: 0 })
    await tick()
    expect(f.sent.some((item) => item.text.includes('superseded'))).toBe(false)
    current.resolve({ ...structuredClone(disk), events: [], latest_event_seq: 0 })
    await refreshing
    expect(f.sent.filter((item) => item.speak).map((item) => item.text).join('')).toBe(final.content)
    f.stream.stop()
  })

  test('reconnect replays only unseen output and stop closes the stream', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const final = disk.events.findLast((event) => event.type === 'acp_message')
    f.emit(final)
    await delay(250)
    f.connect(false)
    expect(f.states.at(-1).error).toContain('Reconnecting')
    f.setRead(async () => structuredClone(disk))
    f.connect(true)
    await f.stream.refresh()
    expect(f.sent.filter((item) => item.speak).map((item) => item.text).join('')).toBe(final.content)
    expect(f.states.at(-1)).toEqual({ activity: null, error: '' })
    f.stream.stop()
    const count = f.sent.length
    f.emit({ ...final, seq: 1000 })
    expect(f.sent).toHaveLength(count)
  })

  test('private reasoning and child output stay out; cancellation does not flush an unfinished answer', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const final = disk.events.findLast((event) => event.type === 'acp_message')
    f.emit({ ...final, type: 'acp_thought', content: 'private' })
    f.emit({ ...final, acp: { ...final.acp, id: 'child', parent_id: disk.session.id }, content: 'child answer' })
    f.emit({ ...final, seq: final.seq + 1, content: 'The answer is still incomplete' })
    f.emit({ ...disk.events.at(-1), seq: final.seq + 2, acp: { ...final.acp, state: 'cancelled' } })
    await delay(250)
    const spoken = f.sent.filter((item) => item.speak).map((item) => item.text).join('')
    expect(spoken).toContain('cancelled')
    expect(spoken).not.toContain('incomplete')
    expect(f.sent.some((item) => item.text.includes('incomplete'))).toBe(false)
    expect(spoken).not.toContain('private')
    expect(spoken).not.toContain('child answer')
    f.stream.stop()
  })

  test('real permission event shapes refresh approval state immediately', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const permission = { id: 'approval', status: 'pending', title: 'Allow the command?' }
    f.setRead(async () => ({ ...structuredClone(disk), events: [], latest_event_seq: 0, acp_permissions: [permission] }))
    f.emit({ type: 'permission_request', session_id: disk.session.id, permission, at: new Date().toISOString() })
    await f.stream.refresh()
    expect(f.sent.at(-1).speak).toBe(true)
    expect(f.sent.at(-1).text).toContain('needs your approval')
    expect(f.states.at(-1).activity).toBe('working')
    f.setRead(async () => ({ ...structuredClone(disk), events: [], latest_event_seq: 0, acp_permissions: [] }))
    f.emit({ type: 'permission_response', session_id: disk.session.id, permission: { ...permission, status: 'resolved' }, at: new Date().toISOString() })
    await f.stream.refresh()
    expect(f.sent.at(-1).speak).toBe(false)
    expect(f.sent.at(-1).text).toContain('working')
    f.stream.stop()
  })

  test('a newer instruction does not make the old unfinished sentence speakable', async () => {
    const f = fixture()
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const reply = { ...disk.events.findLast((event) => event.type === 'acp_message'), content: 'You should delete' }
    f.emit(reply)
    f.setRead(async () => ({ ...structuredClone(disk), events: [reply], messages: [
      ...disk.messages,
      { seq: 2, role: 'user', content: 'Just list the files.', blocks: [], created_at: disk.events.at(-1).at },
    ] }))
    await f.stream.refresh()
    await delay(250)
    expect(f.sent.filter((item) => item.speak)).toEqual([])
    expect(f.sent.at(-1).text).toContain('superseded')
    expect(f.states.at(-1).activity).toBe(null)
    f.stream.stop()
  })

  test('live agent activity prevents idle context replays while the stored status is stale', async () => {
    const f = fixture()
    f.setRead(async () => ({ ...structuredClone(disk), session: { ...disk.session, status: 'idle' }, messages: [], events: [], latest_event_seq: 0 }))
    await f.stream.context()
    f.stream.start()
    const reply = disk.events.findLast((event) => event.type === 'acp_message')
    f.emit(reply)
    expect(f.sent).toEqual([])
    f.emit(disk.events.at(-1))
    expect(f.sent).toHaveLength(1)
    expect(f.sent[0].speak).toBe(false)
    expect(f.sent[0].text).toContain('42 GB free')
    f.stream.stop()
  })

  test('refreshing during a text stream cannot append a coalesced prefix twice', async () => {
    const f = fixture()
    const final = disk.events.findLast((event) => event.type === 'acp_message')
    const first = { ...final, seq: 1, content: 'Disk check: ' }
    const initial = { ...structuredClone(disk), events: [first], latest_event_seq: 1 }
    f.setRead(async () => structuredClone(initial))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const pending = deferred()
    f.setRead(() => pending.promise)
    const refreshing = f.stream.refresh()
    f.emit({ ...final, seq: 2, content: '42 GB free. ' })
    pending.resolve(structuredClone(initial))
    await refreshing
    const spoken = f.sent.filter((item) => item.speak).map((item) => item.text).join('')
    expect(spoken).toBe('Disk check: 42 GB free. ')
    f.stream.stop()
  })

  test('a bot reply is forwarded immediately while narration stays private', async () => {
    const f = fixture()
    const bot = { ...structuredClone(disk), session: { ...disk.session, source_type: 'bot' }, events: [], latest_event_seq: 0 }
    f.setRead(async () => structuredClone(bot))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()
    const narration = disk.events.findLast((event) => event.type === 'acp_message')
    f.emit({ ...narration, seq: 100, content: 'I’ll check your CRM now.' })
    await delay(250)
    expect(f.sent.filter((item) => item.speak)).toEqual([])
    f.emit({ seq: 101, session_id: disk.session.id, type: 'room_message', at: narration.at,
      room_message: { speaker: 'bot', bot_id: disk.session.id, name: 'Lead Generator', text: 'One deal: Park Place, at Lead.' } })
    expect(f.sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['One deal: Park Place, at Lead.'])
    f.stream.stop()
  })

  test('idle SSE reconnect and active-call window shifts never emit spurious context appends', async () => {
    const f = fixture()
    const callId = disk.messages[0].blocks.find((block) => block.type === 'voice_context').id
    const base = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'idle', source_type: 'bot', title: 'Prime' },
      acp_state: 'idle',
      events: [
        { seq: 10, session_id: disk.session.id, type: 'voice_message', at: '2026-11-29T10:00:00Z',
          voice: { id: 'old-u', call_id: 'prior-call', role: 'user', text: 'Earlier question', at: '2026-11-29T10:00:00Z' } },
        { seq: 11, session_id: disk.session.id, type: 'voice_message', at: '2026-11-29T10:00:01Z',
          voice: { id: 'active-u', call_id: callId, role: 'user', text: 'Current call utterance', at: '2026-11-29T10:00:01Z' } },
      ],
      latest_event_seq: 11,
    }
    f.setRead(async () => structuredClone(base))
    await f.stream.context()
    f.stream.start()
    const readsAfterStart = f.reads()
    // Initial SSE open does not trigger a redundant refresh.
    f.connect(true)
    await tick()
    expect(f.reads()).toBe(readsAfterStart)
    expect(f.sent).toEqual([])

    // Simulate an SSE drop + reconnect where active-call voice rows evicted the prior call's row from the paged window.
    f.setRead(async () => ({
      ...structuredClone(base),
      events: [
        { seq: 11, session_id: disk.session.id, type: 'voice_message', at: '2026-11-29T10:00:01Z',
          voice: { id: 'active-u', call_id: callId, role: 'user', text: 'Current call utterance', at: '2026-11-29T10:00:01Z' } },
      ],
      latest_event_seq: 12,
    }))
    f.connect(false)
    f.connect(true)
    await f.stream.refresh()
    expect(f.sent).toEqual([])
    f.stream.stop()
  })

  test('reads canonical SSE replies and refreshes on user_message', async () => {
    const f = fixture()
    const base = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'running', source_type: '' },
      acp_state: 'running',
      messages: [disk.messages[0]],
      events: [],
      latest_event_seq: 10,
    }
    f.setRead(async () => structuredClone(base))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()

    const readsBeforeUser = f.reads()
    f.emit({ seq: 11, session_id: disk.session.id, type: 'user_message', at: disk.messages[0].created_at })
    await tick()
    expect(f.reads()).toBeGreaterThan(readsBeforeUser)

    f.emit({
      seq: 12,
      session_id: disk.session.id,
      type: 'acp_message',
      at: '2026-11-29T10:05:02Z',
      content: 'Cloud reply: 3 open PRs.',
      projection_key: 'acp_text:cloud:reply',
      projection_op: 'append',
      acp: { id: disk.session.id, state: 'running' },
    })
    await delay(250)
    f.emit({
      seq: 13,
      session_id: disk.session.id,
      type: 'acp',
      at: '2026-11-29T10:05:03Z',
      acp: { id: disk.session.id, state: 'idle' },
    })

    const spoken = f.sent.filter((item) => item.speak).map((item) => item.text)
    expect(spoken).toEqual(['Cloud reply: 3 open PRs.'])
    f.stream.stop()
  })

  test('delivers unsent final assistant tail when Cloud completed snapshot flushes assistant_delta into messages', async () => {
    const f = fixture()
    const running = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'running', source_type: '' },
      acp_state: 'running',
      messages: [disk.messages[0]],
      events: [],
      latest_event_seq: 10,
    }
    const completed = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'idle', source_type: '' },
      acp_state: 'idle',
      messages: [
        disk.messages[0],
        { seq: 14, role: 'assistant', content: 'Checked staging. Fixed the steer bug.', blocks: [], created_at: '2026-11-29T10:05:05Z' },
      ],
      events: [
        { seq: 15, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } },
      ],
      latest_event_seq: 15,
    }
    f.setRead(async () => structuredClone(running))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()

    f.emit({
      seq: 12,
      session_id: disk.session.id,
      type: 'acp_message',
      at: '2026-11-29T10:05:02Z',
      content: 'Checked staging. ',
      projection_key: 'acp_text:cloud:reply',
      projection_op: 'append',
      acp: { id: disk.session.id, state: 'running' },
    })
    await delay(250)

    f.setRead(async () => structuredClone(completed))
    f.emit({ seq: 15, session_id: disk.session.id, type: 'session', at: '2026-11-29T10:05:05Z' })
    await f.stream.refresh()

    const spoken = f.sent.filter((item) => item.speak).map((item) => item.text)
    expect(spoken).toEqual(['Checked staging. ', 'Fixed the steer bug.'])
    f.stream.stop()
  })

  test('does not duplicate multi-run Local acp_message turns when messages concatenates both runs', async () => {
    const f = fixture()
    const completed = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'idle', source_type: '' },
      acp_state: 'idle',
      messages: [
        disk.messages[0],
        { seq: 14, role: 'assistant', content: 'Checking files. Done.', blocks: [], created_at: '2026-11-29T10:05:05Z' },
      ],
      events: [
        { seq: 11, session_id: disk.session.id, type: 'acp_message', at: '2026-11-29T10:05:02Z', projection_key: 'acp_text:run1', content: 'Checking files. ' },
        { seq: 12, session_id: disk.session.id, type: 'acp_message', at: '2026-11-29T10:05:04Z', projection_key: 'acp_text:run2', content: 'Done.' },
        { seq: 13, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } },
      ],
      latest_event_seq: 13,
    }
    f.setRead(async () => ({ ...structuredClone(disk), session: { ...disk.session, status: 'running', source_type: '' }, messages: [disk.messages[0]], events: [], latest_event_seq: 10 }))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()

    f.emit(completed.events[0])
    f.emit(completed.events[1])
    await delay(250)

    f.setRead(async () => structuredClone(completed))
    f.emit({ seq: 14, session_id: disk.session.id, type: 'session', at: '2026-11-29T10:05:05Z' })
    await f.stream.refresh()

    const spoken = f.sent.filter((item) => item.speak).map((item) => item.text)
    expect(spoken).toEqual(['Checking files. ', 'Done.'])
    f.stream.stop()
  })

  test('reconciles multi-run Cloud turns flushed into messages without duplicating already-spoken runs', async () => {
    for (const scenario of [
      { name: 'partial second run', written: 'Checking staging.\n\nFixed the steer bug.', emitted: ['Checking staging.', 'Fixed '], want: ['Checking staging.', 'Fixed ', 'the steer bug.'] },
      { name: 'complete second run', written: 'Checking staging.\n\nFixed the steer bug.', emitted: ['Checking staging.', 'Fixed the steer bug.'], want: ['Checking staging.', 'Fixed the steer bug.'] },
      { name: 'only first run streamed', written: 'Checking staging.\n\nFixed the steer bug.', emitted: ['Checking staging.'], want: ['Checking staging.', 'Fixed the steer bug.'] },
      { name: 'no streamed chunks before completion', written: 'Checking staging.\n\nFixed the steer bug.', emitted: [], want: ['Checking staging.\n\nFixed the steer bug.'] },
      { name: 'mid-turn join preserves unheard earlier run on double newline', written: 'Checked staging.\n\nFixed the steer bug.', emitted: ['Fixed '], want: ['Fixed ', 'Checked staging.\n\nthe steer bug.'] },
      { name: 'mid-turn join preserves unheard earlier run on single newline', written: 'Checking staging.\nFixed the steer bug.', emitted: ['Fixed '], want: ['Fixed ', 'Checking staging.\n\nthe steer bug.'] },
      { name: 'skipped middle run is preserved when later run streamed', written: 'Run 1.\n\nRun 2.\n\nRun 3.', emitted: ['Run 1.', 'Run 3.'], want: ['Run 1.', 'Run 3.', 'Run 2.'] },
      { name: 'single-newline separated runs both streamed', written: 'Checking staging.\nFixed the steer bug.', emitted: ['Checking staging.\n', 'Fixed the steer bug.'], want: ['Checking staging.\n', 'Fixed the steer bug.'] },
      { name: 'CRLF-leading second run matches at cursor without repetition', written: 'Checked.\n\r\nFixed it.', emitted: ['Checked.\n', '\r\nFixed '], want: ['Checked.\n', '\r\nFixed ', 'it.'] },
    ]) {
      const f = fixture()
      const running = {
        ...structuredClone(disk),
        session: { ...disk.session, status: 'running', source_type: '' },
        acp_state: 'running',
        messages: [disk.messages[0]],
        events: [],
        latest_event_seq: 10,
      }
      const completed = {
        ...structuredClone(disk),
        session: { ...disk.session, status: 'idle', source_type: '' },
        acp_state: 'idle',
        messages: [
          disk.messages[0],
          { seq: 15, role: 'assistant', content: scenario.written, blocks: [], created_at: '2026-11-29T10:05:05Z' },
        ],
        events: [
          { seq: 16, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } },
        ],
        latest_event_seq: 16,
      }
      f.setRead(async () => structuredClone(running))
      await f.stream.context()
      f.stream.start()
      f.stream.follow(f.task())
      await f.stream.refresh()

      scenario.emitted.forEach((content, idx) => {
        f.emit({
          seq: 11 + idx * 2,
          session_id: disk.session.id,
          type: 'acp_message',
          at: `2026-11-29T10:05:0${idx + 1}Z`,
          content,
          projection_key: `acp_text:cloud:run${idx + 1}`,
          projection_op: 'append',
          acp: { id: disk.session.id, state: 'running', text_run_id: `run${idx + 1}` },
        })
      })
      if (scenario.emitted.length) {
        await delay(250)
      }

      f.setRead(async () => structuredClone(completed))
      f.emit({ seq: 16, session_id: disk.session.id, type: 'session', at: '2026-11-29T10:05:05Z' })
      await f.stream.refresh()

      const spoken = f.sent.filter((item) => item.speak).map((item) => item.text)
      expect(spoken, scenario.name).toEqual(scenario.want)
      f.stream.stop()
    }
  })

  test('reconciles unsent final tail when completed Cloud snapshot arrives after terminal acp idle', async () => {
    const f = fixture()
    const running = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'running', source_type: '' },
      acp_state: 'running',
      messages: [disk.messages[0]],
      events: [],
      latest_event_seq: 10,
    }
    const completed = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'idle', source_type: '' },
      acp_state: 'idle',
      messages: [
        disk.messages[0],
        { seq: 14, role: 'assistant', content: 'Checked staging. Fixed the steer bug.', blocks: [], created_at: '2026-11-29T10:05:05Z' },
      ],
      events: [
        { seq: 15, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } },
      ],
      latest_event_seq: 15,
    }
    f.setRead(async () => structuredClone(running))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()

    f.emit({
      seq: 12,
      session_id: disk.session.id,
      type: 'acp_message',
      at: '2026-11-29T10:05:02Z',
      content: 'Checked staging. ',
      projection_key: 'acp_text:cloud:reply',
      projection_op: 'append',
      acp: { id: disk.session.id, state: 'running' },
    })
    f.setRead(async () => structuredClone(completed))
    f.emit({ seq: 15, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } })
    expect(f.sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['Checked staging. '])

    // Without any manual refresh(), terminal acp:idle automatically refreshes the canonical snapshot and delivers the unsent tail.
    await tick()
    expect(f.sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['Checked staging. ', 'Fixed the steer bug.'])
    f.stream.stop()
  })

  test('fast Cloud turn ending with acp idle and zero streamed deltas speaks only the canonical written answer', async () => {
    const f = fixture()
    const running = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'running', source_type: '' },
      acp_state: 'running',
      messages: [disk.messages[0]],
      events: [],
      latest_event_seq: 10,
    }
    const completed = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'idle', source_type: '' },
      acp_state: 'idle',
      messages: [
        disk.messages[0],
        { seq: 14, role: 'assistant', content: 'Fixed the steer bug.', blocks: [], created_at: '2026-11-29T10:05:05Z' },
      ],
      events: [
        { seq: 15, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } },
      ],
      latest_event_seq: 15,
    }
    f.setRead(async () => structuredClone(running))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()

    f.setRead(async () => structuredClone(completed))
    f.emit({ seq: 15, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } })
    await tick()
    expect(f.sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['Fixed the steer bug.'])
    f.stream.stop()
  })

  test('in-flight stale pre-idle read cannot speak empty-completion fallback before post-idle snapshot arrives', async () => {
    const f = fixture()
    const running = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'running', source_type: '' },
      acp_state: 'running',
      messages: [disk.messages[0]],
      events: [],
      latest_event_seq: 10,
      replay_cursor: 10,
    }
    const completed = {
      ...structuredClone(disk),
      session: { ...disk.session, status: 'idle', source_type: '' },
      acp_state: 'idle',
      messages: [
        disk.messages[0],
        { seq: 14, role: 'assistant', content: 'Fixed the steer bug.', blocks: [], created_at: '2026-11-29T10:05:05Z' },
      ],
      events: [
        { seq: 15, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } },
      ],
      latest_event_seq: 15,
      replay_cursor: 15,
    }
    f.setRead(async () => structuredClone(running))
    await f.stream.context()
    f.stream.start()
    f.stream.follow(f.task())
    await f.stream.refresh()

    const staleRead = deferred()
    const freshRead = deferred()
    let calls = 0
    f.setRead(() => {
      calls += 1
      return calls === 1 ? staleRead.promise : freshRead.promise
    })

    // Kick off a pre-idle read, then deliver acp:idle (seq 15) while staleRead is still in flight.
    const pendingRefresh = f.stream.refresh()
    f.emit({ seq: 15, session_id: disk.session.id, type: 'acp', at: '2026-11-29T10:05:05Z', acp: { id: disk.session.id, state: 'idle' } })

    // Resolving staleRead (cursor 10 < terminal seq 15) must NOT speak an empty-completion fallback.
    staleRead.resolve(structuredClone(running))
    await tick()
    expect(f.sent.filter((item) => item.speak)).toEqual([])

    // Once the post-idle snapshot (cursor 15) arrives, only the canonical written answer is spoken.
    freshRead.resolve(structuredClone(completed))
    await pendingRefresh
    expect(f.sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['Fixed the steer bug.'])
    f.stream.stop()
  })

  test('replays canonical voice-tail golden fixture across snapshot replace and live append without duplication', async () => {
    const sent = []
    let emit
    let syncedCursor
    const [page1, page2] = voiceTailGolden.pages
    const baseUser = {
      seq: 1,
      role: 'user',
      content: 'What changed?',
      blocks: [{ type: 'voice_context', id: 'call-1', request_id: 'req-golden' }],
      created_at: '2026-12-07T11:59:59Z',
    }
    let snapshot = {
      session: { ...page1.want.session, status: 'running', source_type: '' },
      messages: [baseUser],
      events: structuredClone(page1.want.events),
      latest_event_seq: page1.want.replay_cursor,
      replay_cursor: page1.want.replay_cursor,
      history_revision: page1.want.history_revision,
      acp_state: 'running',
    }
    const stream = new VoiceTaskStream(
      {
        read: async () => structuredClone(snapshot),
        subscribe: (_after, onEvent, _onConn, cursor) => {
          emit = onEvent
          syncedCursor = cursor
          return () => {}
        },
      },
      'call-1',
      (text, speak, id, sourceSeq) => sent.push({ text, speak, id, sourceSeq }),
      () => {},
    )
    await stream.context()
    stream.start()
    stream.follow({ id: 'req-golden', callId: 'call-1' })
    await stream.refresh()
    expect(syncedCursor()).toBe(2)
    expect(sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['Checked staging. '])

    emit(structuredClone(page2.want.events[0]))
    await delay(250)
    expect(syncedCursor()).toBe(3)
    expect(sent.filter((item) => item.speak).map((item) => item.text)).toEqual(['Checked staging. ', 'Fixed the steer bug.'])
    stream.stop()
  })
})
