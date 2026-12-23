import { ThreadView } from '@/components/session/ThreadView'
import { SessionPlanPopover } from '@/components/session/SessionPlanPopover'
import type { PlanEntry, SessionEvent } from '@/lib/api/types'
import { historyPage } from '../historyPage'
import { mount, until } from './threadStage'

const thread = 'thread'
const now = Date.now()
const threadUpdatedAt = new Date(now - 180_000).toISOString()
const at = (seq: number) => new Date(now + seq * 1000).toISOString()
const steps = [
  'Review the chat and search layouts',
  'Align the composer and search heights',
  'Verify the thread UI on desktop',
  'Run the production build',
]
const entries = (active: number): PlanEntry[] => steps.map((content, index) => ({
  content,
  status: index === active ? 'in_progress' : index < active ? 'completed' : 'pending',
}))
let cloud = false
let stream: ReadableStreamDefaultController<Uint8Array>
const encoder = new TextEncoder()
const { history_view: _view, ...page } = historyPage(4, 1)
const initialMessages = [
  ['user', 'Polish the new chat and thread layout.'],
  ['assistant', 'I’ll start with the navigation and composer. The search field and composer should sit at the same height.'],
  ['user', 'Keep Back visible, and leave the new-chat action where it is.'],
  ['assistant', 'The navigation bar keeps Back and the thread actions visible. I’ll check that a long step stays in the transcript column and wraps inside the checklist.'],
].map(([role, content], index) => ({
  seq: index + 1, role, content, created_at: at(index + 1), from_user: role === 'user',
  blocks: [{ type: 'text', text: content }],
}))

function planEvent(seq: number, plan: PlanEntry[]): SessionEvent {
  const identity = { seq, session_id: thread, at: at(seq), projection_op: 'replace' as const }
  return cloud
    ? { ...identity, type: 'plan_update', projection_key: `plan_update:${thread}`, plan: { plan } }
    : {
        ...identity, type: 'acp', projection_key: `acp_plan:${thread}`,
        acp: { id: thread, slug: thread, session_id: thread, agent: 'codex', state: 'running', plan },
      }
}

window.fetch = async (input) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href)
  if (pathname.endsWith('/messages')) {
    return Response.json({
      ...page,
      session: { id: thread, slug: thread, title: 'Polish the thread layout', backend: cloud ? 'cloud' : 'local', runtime: 'acp', status: 'running', created_at: threadUpdatedAt, updated_at: threadUpdatedAt, runtime_ref: { agent: 'codex' } },
      acp_state: 'running',
      messages: initialMessages,
      events: [planEvent(5, entries(2))],
    })
  }
  if (pathname.endsWith('/events')) {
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

function update(seq: number, plan: PlanEntry[]) {
  stream.enqueue(encoder.encode(`data: ${JSON.stringify(planEvent(seq, plan))}\n\n`))
}

Object.assign(window, {
  async openThread(backend: 'local' | 'cloud', theme: 'light' | 'dark') {
    cloud = backend === 'cloud'
    document.documentElement.classList.toggle('dark', theme === 'dark')
    mount(thread, <ThreadView sessionId={thread} />)
    await until('live plan did not load', () => stream && document.body.innerText.includes(steps[2]))
  },
  nextPlanStep: () => update(6, entries(3)),
  clearPlan: () => update(7, []),
  openFixedPlan() {
    mount(thread, (
      <div className="fixed left-6 top-[72px]">
        <SessionPlanPopover plan={{ entries: entries(2), activeText: steps[2], updatedAt: at(5) }}>
          {null}
        </SessionPlanPopover>
      </div>
    ))
  },
})
