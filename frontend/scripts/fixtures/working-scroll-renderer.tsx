import { ThreadView } from '@/components/session/ThreadView'
import type { ACPEvent, SessionEvent } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'
import { historyPage } from '../historyPage'
import { atRest, client, element, mount, pinned, rowWith, unmount, until } from './threadStage'

// The real thread view, pinned to its end, while an agent writes a reply and a
// command it left running reports output. Each event waits for the thread to
// come to rest, so every frame between two events belongs to the first.
const id = 'thread'
const LINE = 22
const at = (second: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, second)).toISOString()
const said = (seq: number, role: 'user' | 'assistant', content: string) => ({
  seq, role, content, created_at: at(seq), from_user: role === 'user' || undefined, blocks: [{ type: 'text', text: content }],
})
const { history_view: _view, ...page } = historyPage(3, 1)
const history = {
  session: { id, slug: id, runtime: 'acp', status: 'running', created_at: at(0), updated_at: at(3), runtime_ref: { agent: 'codex' } },
  acp_state: 'running',
  messages: [said(1, 'user', 'Explain the build'), said(2, 'assistant', 'The build has many steps. '.repeat(160).trim()), said(3, 'user', 'Run it')],
  events: [],
  ...page,
}

const encoder = new TextEncoder()
let stream!: ReadableStreamDefaultController<Uint8Array>
window.fetch = async (input) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href)
  if (pathname === `/v1/threads/${id}/messages`) return Response.json(history)
  if (pathname === `/v1/threads/${id}/events`) {
    return new Response(new ReadableStream({
      start(controller) {
        stream = controller
        controller.enqueue(encoder.encode(': live\n\n'))
      },
    }), { headers: { 'X-Jaz-Swarm': 'false' } })
  }
  if (pathname.endsWith('/outbox')) return Response.json([])
  if (pathname.endsWith('/queue')) return Response.json({ queue: [], pending_steers: [] })
  return Response.json({ error: 'not found' }, { status: 404 })
}

const event = (seq: number, type: string, key: string, acp: Partial<ACPEvent>): SessionEvent => ({
  seq, session_id: id, type, at: at(seq), projection_key: `${type}:${key}`, projection_op: 'replace',
  acp: { id, slug: id, agent: 'codex', session_id: 'acp', state: 'running', ...acp },
})
const command = (seq: number, name: string, started: number, status: string, output = '') => event(seq, 'acp_tool', name, {
  tool_calls: [{ id: name, title: name, kind: 'execute', status, raw_input: { command: name }, started_at: at(started), runtime: { terminal_output: output } }],
})
const reply = (seq: number, key: string, content: string): SessionEvent => ({ ...event(seq, 'acp_message', key, {}), projection_op: 'append', content })

const steps: [string, SessionEvent][] = [
  ['check starts', command(4, 'check', 4, 'in_progress')],
  ['check ends', command(5, 'check', 4, 'completed', 'ok')],
  ['build starts', command(6, 'build', 6, 'in_progress')],
  ['reply starts', reply(7, 'first', 'The build is running.')],
  ['build reports', command(8, 'build', 6, 'in_progress', 'one\n')],
  ['reply goes on', reply(9, 'first', ' It compiled, one package after another.'.repeat(6))],
  ['build reports again', command(10, 'build', 6, 'in_progress', 'one\ntwo\n')],
  ['reply ends', reply(11, 'first', ' Now the tests.')],
  ['build ends', command(12, 'build', 6, 'completed', 'one\ntwo\nthree\n')],
  ['answer opens with a marker', reply(13, 'second', '**')],
  ['answer goes on', reply(14, 'second', 'Done:** it passed.')],
]

declare global {
  interface Window {
    scenario: () => Promise<unknown>
  }
}

window.scenario = async () => {
  mount(id, <ThreadView sessionId={id} />)
  await until('the thread did not open', () => rowWith('Run it') && stream)
  const turn = rowWith('Run it')!.closest('[aria-busy] > div')!
  const opened = await atRest(turn, 15)
  let top = opened
  const fell: [string, number][] = []
  const leapt: [string, number][] = []
  for (const [step, next] of steps) {
    const from = top
    let lowest = 0
    let leap = 0
    stream.enqueue(encoder.encode(`data: ${JSON.stringify(next)}\n\n`))
    await until(`${step} never arrived`, () => client.getQueryData<SessionEvent[]>(keys.sessionEvents(id))?.some(({ seq }) => seq === next.seq))
    top = await atRest(turn, 15, (now) => {
      lowest = Math.max(lowest, now - top)
      leap = Math.max(leap, top - now)
      top = now
    })
    if (lowest > 1) fell.push([step, Math.round(lowest)])
    if (leap >= LINE) leapt.push([step, Math.round(leap)])
    if (top > from + 1) fell.push([`${step}, at rest`, Math.round(top - from)])
  }
  const rows = [...turn.querySelectorAll('button[aria-expanded], p')].map((row) => row.textContent)
  const result = { fell, leapt, rows, rose: top < opened - 50, pinned: pinned() }
  unmount()
  element.remove()
  return result
}
