import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CircleCheck, Circle, ImageOff } from 'lucide-react'
import type { MemberState, SwarmMessage, SwarmMember, SwarmOverview } from '@/lib/api/canonicalThreadTypes'
import { fetchSwarm, fetchSwarmScreenshot, swarmQuery } from '@/lib/api/swarm'
import { swarmFeed } from '@/lib/swarmFeed'

const badge: Record<MemberState, string> = {
  working: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  waiting: 'bg-surface-2 text-ink-2',
  stopped: 'bg-surface-2 text-ink-3',
  killed: 'bg-surface-2 text-ink-3',
}

const heading = 'mb-2 text-xs font-medium text-ink-2'
const control = 'rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 disabled:opacity-50'

function MemberRow({ member, threadId }: { member: SwarmMember; threadId: string }) {
  return <li className="flex items-start justify-between gap-2 py-1.5">
    <div className="min-w-0">
      {member.thread_id === threadId
        ? <span className="block break-words text-sm font-medium" aria-current="page">@{member.name}</span>
        : <Link to="/sessions/$sessionId" params={{ sessionId: member.thread_id }} className="block break-words text-sm font-medium underline-offset-2 hover:underline">@{member.name}</Link>}
      <span className="inline-block max-w-full truncate rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2" title={[member.agent, member.model].filter(Boolean).join(' · ')}>
        {[member.agent, member.model].filter(Boolean).join(' · ')}
      </span>
    </div>
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] capitalize transition-colors ${badge[member.state]}`}>{member.state}</span>
  </li>
}

const timeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function BoardStamp({ message }: { message: SwarmMessage }) {
  return <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
    <span className="break-all font-medium text-ink">{message.author}</span>
    <time dateTime={message.at} className="tabular-nums text-ink-3">{timeFormat.format(new Date(message.at))}</time>
    <span className="tabular-nums text-ink-3">#{message.seq}</span>
  </div>
}

function Screenshot({ threadId, seq, index, path }: { threadId: string; seq: number; index: number; path: string }) {
  const target = useRef<HTMLDivElement>(null)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const name = path.split(/[\\/]/).at(-1) || path

  useEffect(() => {
    if (!target.current) return
    const controller = new AbortController()
    let objectUrl = ''
    function load() {
      void fetchSwarmScreenshot(threadId, seq, index, controller.signal).then((data) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(data)
        setUrl(objectUrl)
      }).catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      observer.disconnect()
      load()
    }, { rootMargin: '120px' })
    observer.observe(target.current)
    return () => {
      observer.disconnect()
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [threadId, seq, index])

  return <div ref={target} className="min-h-8">
    {failed
      ? <div className="flex items-center gap-2 break-all py-1 text-xs text-ink-3"><ImageOff size={14} className="shrink-0" />{name} unavailable</div>
      : url
        ? <a href={url} target="_blank" rel="noreferrer" className="block rounded-md focus-visible:outline-2">
            <img src={url} alt={name} onError={() => setFailed(true)} className="max-h-40 w-full rounded-md bg-surface-2 object-contain" />
          </a>
        : <span role="status" className="text-xs text-ink-3">Loading {name}…</span>}
  </div>
}

export function SwarmOverviewPanel({ threadId, visible }: { threadId: string; visible: boolean }) {
  const client = useQueryClient()
  const options = swarmQuery(threadId)
  const query = useQuery({ ...options, enabled: visible })
  if (!query.data) return <div className="px-4 py-3 text-sm text-ink-2" role="status">
    {query.isError ? <button type="button" className={control} onClick={() => void query.refetch()}>Retry loading swarm</button>
      : query.isPending ? 'Loading swarm…' : 'This thread has no swarm.'}
  </div>

  return <SwarmBoard threadId={threadId} data={query.data} onUnavailable={() => client.setQueryData(options.queryKey, null)} />
}

function SwarmBoard({ threadId, data, onUnavailable }: { threadId: string; data: SwarmOverview; onUnavailable: () => void }) {
  const [older, setOlder] = useState<SwarmMessage[]>([])
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderFailed, setOlderFailed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const { messages, before } = swarmFeed(data.messages, older)
  const screenshots = messages.filter((message) => message.screenshots?.length)

  useEffect(() => () => request.current?.abort(), [])

  async function loadOlder() {
    if (before === undefined || request.current) return
    const controller = new AbortController()
    request.current = controller
    setLoadingOlder(true)
    setOlderFailed(false)
    try {
      const previous = await fetchSwarm(threadId, controller.signal, before)
      if (controller.signal.aborted) return
      if (previous) setOlder((prior) => swarmFeed(previous.messages, [...prior, ...data.messages]).messages)
      else onUnavailable()
    } catch {
      if (!controller.signal.aborted) setOlderFailed(true)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setLoadingOlder(false)
    }
  }

  return <div className="scrollbar-quiet h-full overflow-auto px-4 pb-5 pt-2 text-ink">
    <header className="mb-4">
      <h2 className="break-words text-base font-semibold [text-wrap:balance]">{data.title}</h2>
      {data.plan && <div className="mt-1 space-y-1 text-sm text-ink-2">
        <p className="break-words">{data.plan.goal.title}{data.plan.done && <span className="ml-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">Complete</span>}</p>
        {data.plan.goal.line && <p className="break-words text-xs text-ink-3">{data.plan.goal.line}</p>}
      </div>}
    </header>
    <section aria-label="Members" className="border-t border-border/70 py-3">
      <h3 className={heading}>Members</h3>
      <ul>{data.members.map((member) => <MemberRow key={member.thread_id} member={member} threadId={threadId} />)}</ul>
    </section>
    {!!data.plan?.groups?.length && <section aria-label="Work groups" className="border-t border-border/70 py-3">
      <h3 className={heading}>Work groups</h3>
      {data.plan.groups.map((group, i) => <div key={i} className="mb-2 last:mb-0">
        <h4 className="break-words text-sm font-medium">{group.title}</h4>
        <ul className="mt-1 space-y-1">
          {group.tasks.map((task, j) => {
            const State = task.done ? CircleCheck : Circle
            return <li key={j} className="flex items-start gap-2 text-sm text-ink-2">
              <State size={13} className="mt-1 shrink-0" aria-label={task.done ? 'Complete' : 'Open'} />
              <span className="min-w-0 break-words">{task.title}{task.member && <span className="ml-2 text-xs text-ink-3">@{task.member}</span>}</span>
            </li>
          })}
        </ul>
      </div>)}
    </section>}
    {!!screenshots.length && <section aria-label="Screenshots" className="border-t border-border/70 py-3">
      <h3 className={heading}>Screenshots</h3>
      <ol className="space-y-3">
        {screenshots.map((message) => <li key={message.seq} className="space-y-1.5">
          <BoardStamp message={message} />
          {message.screenshots?.map((path, index) => <Screenshot key={index} threadId={threadId} seq={message.seq} index={index} path={path} />)}
        </li>)}
      </ol>
    </section>}
    <section aria-label="Board" className="border-t border-border/70 py-3">
      <h3 className={heading}>Board</h3>
      <ol className="space-y-3">
        {messages.map((message) => <li key={message.seq}>
          <BoardStamp message={message} />
          <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-ink-2">{message.text}</p>
        </li>)}
      </ol>
      {!messages.length && <p className="text-sm text-ink-3">No posts yet.</p>}
      {before !== undefined && <button type="button" className={`mt-2 ${control}`} disabled={loadingOlder} onClick={() => void loadOlder()}>
        {loadingOlder ? 'Loading…' : olderFailed ? 'Retry earlier posts' : 'Load earlier posts'}
      </button>}
    </section>
  </div>
}
