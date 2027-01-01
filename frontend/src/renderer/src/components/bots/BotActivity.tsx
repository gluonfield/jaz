import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowLeft, ArrowUp, ChevronRight, CornerDownRight } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import { RenderedMarkdown } from '@/components/session/MessageMarkdown'
import { QuestionPermissionCard } from '@/components/session/QuestionPermissionCard'
import { Collapse } from '@/components/ui/Collapse'
import { botActivityQuery } from '@/lib/api/bots'
import { newThreadRequestID, submitThreadTurn } from '@/lib/api/canonicalThreads'
import type { Bot, BotOwed, BotOwedThread, BotThreadActivity, SessionEvent } from '@/lib/api/types'
import { type ConnectedTaskThread, connectedTaskThreads, taskName, taskState } from '@/lib/bots'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { clockTime, dayLabel, formatDuration, relativeTime } from '@/lib/format/time'
import { keys } from '@/lib/query/keys'
import { replyExcerpt } from '@/lib/reply'

type Row = { id: string; title: string; step: string; at?: string; task?: BotOwed; form?: SessionEvent }
type Selection = { selected?: string; select: (id?: string) => void }

export function BotActivity({ bot, events, selected, select }: Selection & { bot: Bot; events: SessionEvent[] }) {
  const activity = useQuery(botActivityQuery(bot.id))
  const now = useNow()
  if (activity.isPending) return <p className="text-[13px] text-ink-3">Loading tasks…</p>
  if (!activity.data) return <p role="alert" className="text-[13px] text-danger">Couldn’t load tasks.</p>
  const { owed, items, started, questions } = activity.data
  const waiting: Row[] = []
  const working: Row[] = []
  const resolved: Row[] = []
  const stopped: Row[] = []
  const forms = new Map(questions.map((event) => [event.seq, event]))
  const tasks = [...owed.map((task) => ({ task, at: task.opened_at })), ...items.filter((item) => item.kind === 'task')]
  for (const { task, at } of tasks) {
    const [label, group] = taskState(task)
    const form = task.question_seq ? forms.get(task.question_seq) : undefined
    if (form) forms.delete(form.seq)
    const title = taskName(task)
    const answered = form?.permission?.status === 'selected'
    const step = answered ? 'Answer received' : form?.permission?.questions?.[0]?.question || task.question || task.next || (task.request !== title ? task.request : label)
    const row = { id: String(task.id), title, step, at, task, form }
    if (group === 'Stopped') stopped.push(row)
    else if (group === 'Done') resolved.push(row)
    else if (!answered && task.status === 'waiting_for_user') waiting.push(row)
    else working.push(row)
  }
  for (const form of forms.values()) {
    const fields = form.permission?.questions
    if (!fields?.length) continue
    waiting.push({ id: form.permission!.id, title: fields[0].question, step: fields.length > 1 ? fields.length + ' questions' : bot.name, at: form.at, form })
  }
  const threads = items.filter((item) => item.kind !== 'task')
  const current = selected && [...waiting, ...working, ...resolved, ...stopped].find((row) => row.id === selected)
  if (selected) {
    return (
      <TaskChat key={selected} bot={bot} row={current || undefined} events={events} onBack={() => select()}>
        {current && current.task && connectedTaskThreads(current.task, started).map((entry) => (
          <ThreadLink key={entry.id} line={connectedThreadLine(entry, now)} depth={entry.depth}>
            <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-3" />
          </ThreadLink>
        ))}
      </TaskChat>
    )
  }
  const list = { now, select }
  return (
    <div className="flex flex-col gap-3">
      <Band {...list} title="Waiting on you" rows={waiting} empty="Nothing waiting on you." waiting />
      <Band {...list} title="Working" rows={working} empty="Nothing running right now." />
      <Band {...list} title="Resolved" rows={resolved} empty="No completed tasks yet." folded />
      {!!stopped.length && <Band {...list} title="Stopped" rows={stopped} folded />}
      {!!threads.length && (
        <details>
          <summary className="cursor-pointer px-2 text-[12px] leading-7 text-ink-3 hover:text-ink">Thread history</summary>
          <ThreadHistory threads={threads} now={now} />
        </details>
      )}
    </div>
  )
}

function Band({ title, rows, empty, waiting, folded, now, select }: {
  title: string; rows: Row[]; empty?: string; waiting?: boolean; folded?: boolean; now: number; select: Selection['select']
}) {
  const [open, setOpen] = useState(!folded)
  const [first, setFirst] = useState(rows[0]?.id)
  if (first !== rows[0]?.id) {
    setFirst(rows[0]?.id)
    if (title === 'Resolved' && rows.length) setOpen(true)
  }
  const reduced = useReducedMotion()
  return (
    <section aria-label={title}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-[7px] bg-ink/[0.04] px-2 text-[12.2px] text-ink-2 transition-colors hover:bg-ink/[0.07] dark:bg-ink/[0.06]">
        <ChevronRight size={12} aria-hidden className={`text-ink-3 motion-safe:transition-transform ${open ? 'rotate-90' : ''}`} />
        {waiting && !!rows.length && <span className="size-[5px] rounded-full bg-amber-500" />}
        <span className="font-medium">{title}</span>
        <span className="text-[11.8px] text-ink-3 tabular-nums">{rows.length}</span>
      </button>
      <Collapse open={open}>
        <div className="pt-[5px] pb-0.5">
          <AnimatePresence initial={false}>
            {rows.map(({ id, title, step, at }) => (
              <motion.div key={id} initial={{ height: 0, opacity: 0, y: -6 }} animate={{ height: 'auto', opacity: 1, y: 0 }}
                exit={{ height: 0, opacity: 0 }} transition={{ duration: reduced ? 0 : 0.29, ease: [0.22, 1, 0.36, 1] }}
                className="group/row overflow-hidden">
                <button type="button" onClick={() => select(id)} title={title}
                  className="flex w-full cursor-pointer flex-col gap-0.5 border-b border-ink/[0.065] p-[9px] text-left transition-[background-color,border-radius] duration-150 group-last/row:border-transparent hover:rounded-lg hover:border-transparent hover:bg-list-hover focus-visible:-outline-offset-2">
                  <span className="flex w-full items-baseline justify-between gap-2">
                    <span className="truncate text-[13.3px] font-medium tracking-[-0.01em]">{title}</span>
                    {at && <time dateTime={at} className="shrink-0 text-[11.5px] text-ink-3 tabular-nums">{relativeTime(at, now)}</time>}
                  </span>
                  <span className="w-full truncate text-[12.1px] leading-[1.35] text-ink-2">{step}</span>
                  {waiting && <span className="mt-1 -ml-[7px] rounded-md px-[7px] py-0.5 text-[11.8px] font-medium text-ink-2 hover:bg-list-hover hover:text-ink">Reply in chat ↗</span>}
                </button>
              </motion.div>
            ))}
          </AnimatePresence>
          {!rows.length && <p className="px-[9px] pt-2.5 pb-1.5 text-[12.2px] text-ink-3">{empty}</p>}
        </div>
      </Collapse>
    </section>
  )
}

function TaskChat({ bot, row, events, onBack, children }: {
  bot: Bot; row?: Row; events: SessionEvent[]; onBack: () => void; children: ReactNode
}) {
  const viewer = useIsCloudViewer()
  const task = row?.task
  const workers = task?.threads?.filter((thread) => !thread.parent_id || thread.parent_id === bot.id)
  const messages = task ? events.flatMap(({ room_message: room }) => room?.task?.ids.includes(task.id) ? [room.text] : []) : []
  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={(event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onBack()
    }}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 text-[13px]">
        <button type="button" onClick={onBack} className="flex cursor-pointer items-center gap-1 text-ink-2 hover:text-ink">
          <ArrowLeft size={14} aria-hidden /> Tasks
        </button>
        <ChevronRight size={12} aria-hidden className="shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1 truncate font-medium" title={row?.title}>{row?.title ?? 'Answered'}</span>
        {workers?.length === 1 && (
          <Link to="/sessions/$sessionId" params={{ sessionId: workers[0].id }} className="shrink-0 text-[12px] text-ink-2 hover:text-ink">Open full ↗</Link>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-[18px] text-[13px] leading-5 wrap-anywhere">
        {task && <p className="max-w-[90%] self-end rounded-2xl bg-surface px-3.5 py-2.5 whitespace-pre-wrap">{task.request}</p>}
        {messages.map((text, i) => <RenderedMarkdown key={i} text={text} />)}
        {row && !row.form && !messages.includes(row.step) && row.step !== task?.request && <RenderedMarkdown text={row.step} />}
        {!row && <p role="status" className="text-ink-2">This question is no longer open.</p>}
        {row?.form && (!viewer || row.form.permission?.status !== 'pending') && <QuestionPermissionCard key={row.form.permission?.id} event={row.form} />}
        <div>{children}</div>
      </div>
      {task && !viewer && row?.form?.permission?.status !== 'pending' && <TaskReply bot={bot} task={task} />}
    </div>
  )
}

function TaskReply({ bot, task }: { bot: Bot; task: BotOwed }) {
  const client = useQueryClient()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const send = async () => {
    if (busy || !text.trim()) return
    setBusy(true)
    setError('')
    try {
      const question = task.question_seq && task.question
      await submitThreadTurn(bot.id, {
        client_request_id: newThreadRequestID(),
        text: question ? text.trim() : `Re: ${taskName(task)} (#${task.id})\n\n${text.trim()}`,
        contexts: question ? [{ type: 'reply', role: 'assistant', id: `e${bot.id}:${task.question_seq}`, text: replyExcerpt(question) }] : undefined,
      })
      setSent(true)
      setText('')
      void client.invalidateQueries({ queryKey: keys.sessionMessages(bot.id) })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t send reply.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="m-3 rounded-2xl border border-border bg-surface p-2">
      <div className="flex items-end gap-1">
        <textarea rows={2} aria-label="Reply in chat" placeholder={`Reply to ${bot.name}…`} value={text} disabled={busy}
          onChange={(event) => {
            setSent(false)
            setText(event.target.value)
          }} className="min-w-0 flex-1 resize-none p-1 text-[13px] outline-none"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            void send()
          }} />
        <button type="button" onClick={send} disabled={!text.trim() || busy} aria-label="Send reply"
          className="grid size-7 cursor-pointer place-items-center rounded-full bg-primary text-on-primary disabled:opacity-40">
          <ArrowUp size={16} />
        </button>
      </div>
      {sent && <p role="status" className="px-1 text-xs text-ink-3">Reply sent</p>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  )
}

function Heading({ count, children }: { count?: number; children: string }) {
  return (
    <h3 className="mb-1 text-[12px] font-medium text-ink-3">
      {children}
      {count ? <span className="ml-0.5 font-normal tabular-nums opacity-70"> {count}</span> : null}
    </h3>
  )
}

function ThreadHistory({ threads, now }: { threads: BotThreadActivity[]; now: number }) {
  if (!threads.length) return null
  const days = new Map<string, BotThreadActivity[]>()
  for (const thread of threads) {
    const day = dayLabel(thread.at, now)
    const list = days.get(day)
    if (list) list.push(thread)
    else days.set(day, [thread])
  }
  return (
    <section aria-label="Threads" className="flex flex-col gap-3">
      <Heading>Threads</Heading>
      {[...days].map(([day, list]) => (
        <section key={day} aria-label={day}>
          <h4 className="text-[12px] text-ink-3">{day}</h4>
          <ul>
            {list.map((item) => <li key={item.thread_id}><ThreadLink line={activityLine(item, now)} /></li>)}
          </ul>
        </section>
      ))}
    </section>
  )
}

// A thread in one line: its name and how far it got, with the reason a
// failed run gave.
type ThreadLine = { id: string; title: string; state: string; tone?: Tone; hint?: string }

const ENDS: Partial<Record<string, string>> = { error: 'Failed', skipped: 'Skipped', cancelled: 'Stopped' }

function activityLine(item: BotThreadActivity, now: number): ThreadLine {
  const line = { id: item.thread_id, title: item.title || 'Side chat', hint: item.text }
  if (item.running) return { ...line, state: `Running for ${formatDuration(now - Date.parse(item.at))}`, tone: 'running' }
  return { ...line, state: ENDS[item.status ?? ''] ?? clockTime(item.at), tone: item.status === 'error' ? 'danger' : undefined }
}

const THREAD_STATES: Record<BotOwedThread['state'], [string, Tone?]> = {
  working: ['Working', 'running'],
  background: ['Working', 'running'],
  finished: ['Finished'],
  failed: ['Failed', 'danger'],
  idle: ['Not started'],
  gone: ['Archived'],
}

function taskThreadLine(thread: BotOwedThread): ThreadLine {
  const [state, tone] = THREAD_STATES[thread.state] ?? [thread.state]
  return { id: thread.id, title: thread.title || thread.id, state, tone }
}

function connectedThreadLine(entry: ConnectedTaskThread, now: number): ThreadLine {
  if (entry.thread) return taskThreadLine(entry.thread)
  if (entry.activity) return activityLine(entry.activity, now)
  return { id: entry.id, title: entry.id, state: '' }
}

function ThreadLink({ line, depth = 0, onClick, children }: { line: ThreadLine; depth?: number; onClick?: () => void; children?: ReactNode }) {
  const indent = depth > 0 ? Math.min(depth, 4) * 14 : 0
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: line.id }}
      title={line.hint || line.title}
      onClick={onClick}
      style={indent ? { paddingLeft: `${8 + indent}px` } : undefined}
      className="-mx-2 flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-left text-[13px] transition-colors hover:bg-list-hover"
    >
      {depth > 0 ? <CornerDownRight size={12} aria-hidden className="shrink-0 text-ink-3" /> : null}
      <span className="min-w-0 flex-1 truncate text-ink">{line.title}</span>
      {line.state ? <span className={`shrink-0 text-[12px] tabular-nums ${line.tone ? TONES[line.tone] : 'text-ink-3'}`}>{line.state}</span> : null}
      {children}
    </Link>
  )
}

const TONES = { running: 'text-running', danger: 'text-danger' }
type Tone = keyof typeof TONES

// A clock that ticks every half minute, for running times.
function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}
