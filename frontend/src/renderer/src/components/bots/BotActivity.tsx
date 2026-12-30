import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight, CornerDownRight } from 'lucide-react'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { Collapse } from '@/components/ui/Collapse'
import { Modal } from '@/components/ui/Modal'
import { botActivityQuery } from '@/lib/api/bots'
import type { Bot, BotOwed, BotOwedThread, BotThreadActivity } from '@/lib/api/types'
import { type ConnectedTaskThread, type TaskGroup, connectedTaskThreads, taskBrief, taskName, taskState } from '@/lib/bots'
import { clockTime, dayLabel, formatDuration, fullTime, relativeTime } from '@/lib/format/time'

const RECENT_TASKS = 3

type TaskRow = { task: BotOwed; at?: string }

export function BotActivity({ bot }: { bot: Bot }) {
  const activity = useQuery(botActivityQuery(bot.id))
  const [shown, setShown] = useState<number>()
  const now = useNow()
  if (activity.isPending) {
    return <p className="text-[13px] text-ink-3">Loading activity…</p>
  }
  if (!activity.data) {
    return <p role="alert" className="text-[13px] text-danger">Couldn’t load activity.</p>
  }
  const { owed, items, started } = activity.data
  if (!owed.length && !items.length) {
    return <p className="text-[13px] text-ink-3">No tasks yet.</p>
  }
  const tasks: TaskRow[] = [...owed.map((task) => ({ task })), ...items.filter((item) => item.kind === 'task')]
  const threads = items.filter((item) => item.kind !== 'task')
  const task = tasks.find((row) => row.task.id === shown)?.task
  const groups: Record<TaskGroup, TaskRow[]> = { Active: [], Blocked: [], Done: [], Stopped: [] }
  for (const row of tasks) {
    const [, group] = taskState(row.task)
    groups[group].push(row)
  }
  const earlier = groups.Done.slice(RECENT_TASKS)
  const onlyHistory = !groups.Active.length && !groups.Blocked.length && !groups.Done.length
  const section = (name: string, rows: TaskRow[], tone = 'text-ink-3') => rows.length ? (
    <section aria-label={name}>
      <h3 className={`flex items-center gap-2 border-b border-ink/8 pb-1.5 text-[12px] leading-6 font-semibold ${tone}`}>{name} <span className="text-ink-3 tabular-nums">{rows.length}</span></h3>
      <ul>
        {rows.map(({ task, at }) => {
          const title = taskName(task)
          return (
            <li key={task.id} className="flex flex-col">
              <button
                type="button"
                title={at ? fullTime(at) : title}
                onClick={() => setShown(task.id)}
                className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg py-2 pl-2.5 pr-1 text-left text-[13px] leading-5 text-ink transition-colors hover:bg-list-hover active:bg-list-active"
              >
                <span className={`line-clamp-2 wrap-anywhere ${at ? 'text-ink-2' : ''}`}>{title}</span>
                {at ? <time dateTime={at} className="shrink-0 text-[12px] text-ink-3 tabular-nums">{relativeTime(at, now)}</time> : <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-3" />}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  ) : null
  return (
    <div className="flex flex-col gap-6">
      {section('Active', groups.Active, 'text-[#31559a] dark:text-[#b6c7e6]')}
      {section('Blocked', groups.Blocked, 'text-accent-strong')}
      {section('Recently done', groups.Done.slice(0, RECENT_TASKS))}
      {earlier.length || groups.Stopped.length || threads.length ? (
        <details open={onlyHistory}>
          <summary className="cursor-pointer text-[13px] leading-8 font-medium text-ink-3 hover:text-ink">History</summary>
          <div className="mt-3 flex flex-col gap-5">
            {section('Earlier completions', earlier)}
            {section('Stopped', groups.Stopped)}
            <ThreadHistory threads={threads} now={now} />
          </div>
        </details>
      ) : null}
      {task ? (
        <TaskModal
          botId={bot.id}
          task={task}
          threads={connectedTaskThreads(task, started)}
          now={now}
          onClose={() => setShown(undefined)}
        />
      ) : null}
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

// A task at a glance: its name and state, its latest note or what was asked
// in a couple of lines, its question in the chat when it waits on you, and
// its threads to open. Text that says more stays behind Full details.
function TaskModal({
  botId,
  task,
  threads,
  now,
  onClose,
}: {
  botId: string
  task: BotOwed
  threads: ConnectedTaskThread[]
  now: number
  onClose: () => void
}) {
  const name = taskName(task)
  const [label, group] = taskState(task)
  const request = task.request.trim()
  const note = task.next?.trim() ?? ''
  const brief = taskBrief(note || request)
  const noteLabel = group === 'Stopped' ? 'Reason' : 'Next step'
  const details = [['Request', request], [noteLabel, note]].filter(([, text]) => text && text !== brief && text !== name)
  // The chat jumps to a message once per link, so a repeated click scrolls itself.
  const toMessage = (event: MouseEvent<HTMLAnchorElement>) => {
    onClose()
    document.getElementById(event.currentTarget.hash.slice(1))?.scrollIntoView({ block: 'center' })
  }
  return (
    <Modal open onClose={onClose} title={name} size="sm" chromeless>
      <div className="flex flex-col gap-4 p-5 text-[13px] leading-[19px]">
        <header className="flex flex-col gap-1 pr-7">
          <h2 className="text-[16px] font-semibold leading-[22px] text-balance wrap-break-word text-ink">{name}</h2>
          <p className={`text-[12px] ${group === 'Blocked' ? 'font-medium text-accent-strong' : 'text-ink-3'}`}>{label}</p>
        </header>
        {brief && brief !== name ? <p className="text-pretty wrap-break-word text-ink-2">{brief}</p> : null}
        {task.status === 'waiting_for_user' && task.question_seq ? (
          <Link to="/bots/$botId" params={{ botId }} search={{ message: task.question_seq }} hash={`message-${task.question_seq}`} onClick={toMessage} className="inline-flex h-8 items-center self-start rounded-full bg-primary px-3 font-medium text-on-primary transition-colors duration-150 hover:bg-primary-strong">Answer in chat</Link>
        ) : null}
        {threads.length ? (
          <section aria-label="Threads" className="flex flex-col">
            <Heading count={threads.length}>Threads</Heading>
            <ul className="flex flex-col">
              {threads.map((entry) => (
                <li key={entry.id}>
                  <ThreadLink line={connectedThreadLine(entry, now)} depth={entry.depth} onClick={onClose}>
                    <ChevronRight size={14} aria-hidden className="-mr-1 shrink-0 text-ink-3" />
                  </ThreadLink>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {details.length ? (
          <TaskDetails>
            {details.map(([heading, text]) => (
              <section key={heading} aria-label={heading} className="flex flex-col pt-3">
                <Heading>{heading}</Heading>
                <p className="whitespace-pre-wrap wrap-break-word text-ink-2">{text}</p>
              </section>
            ))}
          </TaskDetails>
        ) : null}
      </div>
    </Modal>
  )
}

function TaskDetails({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="flex flex-col">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex cursor-pointer items-center gap-1 self-start text-[12px] text-ink-3 transition-colors duration-150 hover:text-ink-2">
        <ChevronRight size={12} aria-hidden className={`transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
        Full details
      </button>
      <Collapse open={open}>{children}</Collapse>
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
