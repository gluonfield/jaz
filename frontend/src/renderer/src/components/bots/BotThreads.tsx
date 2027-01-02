import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { MarkdownText } from '@/components/session/MarkdownText'
import { RenderedMarkdown } from '@/components/session/MessageMarkdown'
import { QuestionPermissionCard } from '@/components/session/QuestionPermissionCard'
import { Collapse } from '@/components/ui/Collapse'
import { botThreadsQuery } from '@/lib/api/bots'
import type { BotThreadPage, BotThreadRow, SessionEvent } from '@/lib/api/canonicalThreadTypes'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { relativeTime } from '@/lib/format/time'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import { eventAnchor, replyExcerpt } from '@/lib/reply'
import { appendSessionPrompt } from '@/lib/sessionPrompt'

const bands = {
  waiting: 'Waiting on you',
  working: 'Working',
  resolved: 'Resolved',
  stopped: 'Stopped',
}

type Select = (row: BotThreadRow) => void

export function BotThreads({ page, select, more }: { page: BotThreadPage; select: Select; more: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      {(Object.keys(bands) as BotThreadRow['section'][]).map((section) => (
        <Band key={section} section={section} rows={page.threads.filter((row) => row.section === section)}
          questions={section === 'waiting' ? page.questions : undefined} select={select} />
      ))}
      {page.more && <button type="button" className="cursor-pointer py-2 text-xs text-ink-2 hover:text-ink" onClick={more}>Load older threads</button>}
    </div>
  )
}

function Band({ section, rows, questions, select }: {
  section: BotThreadRow['section']
  rows: BotThreadRow[]
  questions?: SessionEvent[]
  select: Select
}) {
  const folded = section === 'resolved' || section === 'stopped'
  const [open, setOpen] = useState(!folded)
  const [first, setFirst] = useState(rows[0]?.id)
  if (folded && first !== rows[0]?.id) {
    setFirst(rows[0]?.id)
    if (rows.length && (!first || rows.some((row) => row.id === first))) setOpen(true)
  }
  const count = rows.length + (questions?.length ?? 0)
  if (!count && section === 'stopped') return null
  const waiting = section === 'waiting'
  const now = Date.now()
  return (
    <section aria-label={bands[section]} className={folded ? 'bot-history' : undefined}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-lg bg-ink/[0.04] px-2 text-[12.2px] text-ink-2 transition-colors hover:bg-ink/[0.07] dark:bg-ink/[0.06]">
        <ChevronRight size={12} aria-hidden className={`text-ink-3 motion-safe:transition-transform ${open ? 'rotate-90' : ''}`} />
        {waiting && !!count && <span className="size-[5px] rounded-full bg-amber-500" />}
        <span className="font-medium">{bands[section]}</span>
        <span className="text-[11.8px] text-ink-3 tabular-nums">{count}</span>
      </button>
      <div className={`bot-thread-band grid ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`} inert={!open}>
        <div className="min-h-0 overflow-hidden">
          <div className="pt-[5px] pb-0.5">
            <Questions events={questions} />
            {rows.map((row) => <ThreadRow key={row.id} row={row} select={select} now={now} />)}
            {!count && <p className="px-[9px] pt-2.5 pb-1.5 text-[12.2px] text-ink-3">{waiting ? 'Nothing waiting on you.' : folded ? 'No completed threads yet.' : 'Nothing running right now.'}</p>}
          </div>
        </div>
      </div>
    </section>
  )
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })

function questionPreview(message: string) {
  const parts = Array.from(sentences.segment(message))
  return parts.findLast(({ segment }) => /[?？؟]\s*$/u.test(segment))?.segment ?? message
}

function ThreadRow({ row, select, now }: { row: BotThreadRow; select: Select; now: number }) {
  const [open, setOpen] = useState(false)
  const first = row.questions?.[0]
  const waiting = row.section === 'waiting' && !!first
  const message = first?.room_message?.text
  const step = row.description || first?.permission?.questions?.[0]?.question
  return (
    <div className="bot-thread-row">
      <button
        type="button"
        data-worker={row.id}
        aria-expanded={waiting ? open : undefined}
        onClick={() => waiting ? setOpen(!open) : select(row)}
        title={row.title}
        className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg p-[9px] text-left transition-colors hover:bg-list-hover focus-visible:-outline-offset-2"
      >
        <span className="flex w-full items-baseline justify-between gap-2">
          <span className="truncate text-[13.3px] font-medium tracking-[-0.01em]">{row.title}</span>
          <time dateTime={row.updated_at} className="shrink-0 text-[11.5px] text-ink-3 tabular-nums">{relativeTime(row.updated_at, now)}</time>
        </span>
        {message ? (
          <span className="line-clamp-3 text-[12.1px] leading-[1.35] wrap-anywhere text-ink-2">
            <MarkdownText text={questionPreview(message)} />
          </span>
        ) : step && <span className="w-full truncate text-[12.1px] leading-[1.35] text-ink-2">{step}</span>}
        {row.reviewing && <span className="text-[11.8px] text-ink-3">Awaiting review</span>}
        {waiting && (
          <span className="mt-1 inline-flex items-center gap-1 text-[11.8px] font-medium text-ink-2">
            {open ? 'Hide' : 'Answer'}
            <ChevronRight size={12} aria-hidden className={open ? 'rotate-90' : ''} />
          </span>
        )}
      </button>
      {waiting && (
        <Collapse open={open}>
          <Questions events={row.questions} />
          <button type="button" onClick={() => select(row)}
            className="mb-2 inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs text-ink-2 hover:bg-list-hover hover:text-ink">
            Open thread <ArrowUpRight size={12} aria-hidden />
          </button>
        </Collapse>
      )}
    </div>
  )
}

function Questions({ events }: { events?: SessionEvent[] }) {
  const viewer = useIsCloudViewer()
  return events?.map((event) => {
    const anchor = eventAnchor(event)
    const message = event.room_message?.text
    if (viewer) return <div key={anchor} className="my-2">{message || event.permission?.questions?.[0]?.question}</div>
    if (message && anchor) return <TaskReply key={anchor} botId={event.session_id} anchor={anchor} question={message} />
    return <div key={anchor} className="my-2"><QuestionPermissionCard event={event} /></div>
  })
}

function TaskReply({ botId, anchor, question }: { botId: string; anchor: string; question: string }) {
  const client = useQueryClient()
  const [text, setText] = useState('')
  const reply = useMutation({
    mutationFn: (answer: string) => appendSessionPrompt(botId, answer, {
      contexts: [{ type: 'reply', id: anchor, role: 'assistant', text: replyExcerpt(question) }],
    }),
    onSuccess: () => {
      setText('')
      invalidateSessionLists(client)
      void client.invalidateQueries({ queryKey: keys.sessionMessages(botId) })
    },
  })
  return (
    <form className="my-2 flex flex-col gap-2 rounded-card border border-border bg-surface p-3" onSubmit={(event) => {
      event.preventDefault()
      if (text.trim() && !reply.isPending) reply.mutate(text)
    }}>
      <RenderedMarkdown text={question} className="chat-prose wrap-anywhere" artifactPreview />
      <input className="h-10 rounded-lg bg-bg px-2 text-[13px] placeholder:text-ink-3" aria-label="Reply to bot"
        placeholder="Type your reply…" value={text} disabled={reply.isPending} onChange={(event) => setText(event.target.value)} />
      <div className="flex items-center justify-end gap-2">
        {reply.isError && <span role="alert" className="text-xs text-danger">{reply.error.message}</span>}
        {reply.isSuccess && !text && <span role="status" className="text-xs text-ink-2">Reply sent</span>}
        <button type="submit" disabled={reply.isPending || !text.trim()}
          className="relative h-8 shrink-0 cursor-pointer rounded-full bg-primary px-3.5 text-[13px] font-medium text-on-primary after:absolute after:inset-x-0 after:-inset-y-1 hover:bg-primary-strong disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-ink-3">
          {reply.isPending ? 'Sending…' : 'Send reply'}
        </button>
      </div>
    </form>
  )
}

export function BotThreadQuestions({ botId, threadId }: { botId: string; threadId: string }) {
  const { data } = useQuery(botThreadsQuery(botId))
  const row = data?.threads.find((thread) => thread.id === threadId)
  // The transcript already renders questions asked by the worker itself.
  return <Questions events={row?.questions?.filter((event) => event.session_id !== threadId)} />
}
