import { Link } from '@tanstack/react-router'
import { ArrowUpRight, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react'
import { motion, useIsPresent, useReducedMotion } from 'motion/react'
import { useState } from 'react'
import { QuestionPermissionCard } from '@/components/session/QuestionPermissionCard'
import { ThreadView } from '@/components/session/ThreadView'
import type { BotThreadPage, BotThreadRow, SessionEvent } from '@/lib/api/canonicalThreadTypes'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { relativeTime } from '@/lib/format/time'

const bands = {
  waiting: 'Waiting on you',
  working: 'Working',
  resolved: 'Resolved',
  stopped: 'Stopped',
}

type Select = (id: string) => void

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

function ThreadRow({ row, select, now }: { row: BotThreadRow; select: Select; now: number }) {
  const [open, setOpen] = useState(false)
  const waiting = row.section === 'waiting'
  const step = row.description || row.questions?.[0]?.permission?.questions?.[0]?.question
  return (
    <div className="bot-thread-row">
      <button
        type="button"
        data-worker={row.id}
        aria-expanded={waiting ? open : undefined}
        onClick={() => waiting ? setOpen(!open) : select(row.id)}
        title={row.title}
        className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg p-[9px] text-left transition-colors hover:bg-list-hover focus-visible:-outline-offset-2"
      >
        <span className="flex w-full items-baseline justify-between gap-2">
          <span className="truncate text-[13.3px] font-medium tracking-[-0.01em]">{row.title}</span>
          <time dateTime={row.updated_at} className="shrink-0 text-[11.5px] text-ink-3 tabular-nums">{relativeTime(row.updated_at, now)}</time>
        </span>
        {step && <span className="w-full truncate text-[12.1px] leading-[1.35] text-ink-2">{step}</span>}
        {row.reviewing && <span className="text-[11.8px] text-ink-3">Awaiting review</span>}
        {waiting && (
          <span className="mt-1 inline-flex items-center gap-1 text-[11.8px] font-medium text-ink-2">
            {open ? 'Hide' : 'Answer'}
            <ChevronRight size={12} aria-hidden className={open ? 'rotate-90' : ''} />
          </span>
        )}
      </button>
      {waiting && (
        <div className={`bot-thread-band grid ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`} inert={!open}>
          <div className="min-h-0 overflow-hidden">
            <Questions events={row.questions} />
            <button type="button" onClick={() => select(row.id)}
              className="mb-2 inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs text-ink-2 hover:bg-list-hover hover:text-ink">
              Open thread <ArrowUpRight size={12} aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function Questions({ events }: { events?: SessionEvent[] }) {
  const viewer = useIsCloudViewer()
  return events?.map((event) => (
    <div key={event.session_id + ':' + event.permission?.id} className="my-2">
      {viewer ? event.permission?.questions?.[0]?.question : <QuestionPermissionCard event={event} />}
    </div>
  ))
}

export function BotThread({ id, row, back }: { id: string; row?: BotThreadRow; back: () => void }) {
  const reduced = useReducedMotion()
  const present = useIsPresent()
  return (
    <motion.div data-thread-input="" className="bot-worker-view absolute inset-y-0 left-0 flex flex-col bg-bg" inert={!present}
      initial={{ x: 18, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 18, opacity: 0 }}
      transition={{ duration: reduced ? 0 : 0.24, ease: [0.32, 0.72, 0, 1], opacity: { duration: reduced ? 0 : 0.18, ease: [0.23, 1, 0.32, 1] } }}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 text-[13px]">
        <button type="button" autoFocus onClick={back} className="flex cursor-pointer items-center rounded-lg px-2 py-1.5 hover:bg-list-hover">
          <ChevronLeft size={15} aria-hidden />Back
        </button>
        <span className="min-w-0 flex-1 truncate font-medium" title={row?.title}>{row?.title ?? 'Thread'}</span>
        <Link to="/sessions/$sessionId" params={{ sessionId: id }} className="flex items-center gap-1 text-xs text-ink-2 hover:text-ink">
          Open full <ExternalLink size={13} aria-hidden />
        </Link>
      </header>
      <div className="relative min-h-0 flex-1 overflow-hidden [--titlebar-height:0px]">
        <ThreadView sessionId={id} embedded={{ questions: <Questions events={row?.questions?.filter((event) => event.session_id !== id)} /> }} />
      </div>
    </motion.div>
  )
}
