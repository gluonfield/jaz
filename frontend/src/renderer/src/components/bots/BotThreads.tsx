import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useState } from 'react'
import { RenderedMarkdown } from '@/components/session/MessageMarkdown'
import { QuestionPermissionCard } from '@/components/session/QuestionPermissionCard'
import { AnimatedList, AnimatedListItem } from '@/components/ui/AnimatedList'
import { Collapse } from '@/components/ui/Collapse'
import type { BotThreadPage, BotThreadRow } from '@/lib/api/canonicalThreadTypes'
import type { SessionEvent } from '@/lib/api/types'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { relativeTime } from '@/lib/format/time'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'
import { eventAnchor, replyExcerpt } from '@/lib/reply'
import { appendSessionPrompt } from '@/lib/sessionPrompt'

const bands = {
  waiting: 'Waiting on you',
  working: 'Working',
  resolved: 'Resolved',
}

type Select = (row: BotThreadRow) => void

export function BotThreads({ page, select, more }: { page: BotThreadPage; select: Select; more: (loaded: number) => void }) {
  const groups: Record<keyof typeof bands, BotThreadRow[]> = { waiting: [], working: [], resolved: [] }
  for (const row of page.threads) groups[row.section === 'stopped' ? 'resolved' : row.section].push(row)
  const loadMore = page.more ? () => more(groups.resolved.length) : undefined
  return (
    <>
      <Band section="waiting" rows={groups.waiting} questions={page.questions} select={select} />
      <AnimatePresence initial={false}>
        {groups.working.length > 0 && <Band section="working" rows={groups.working} select={select} />}
      </AnimatePresence>
      <Band section="resolved" rows={groups.resolved} select={select} more={loadMore} />
    </>
  )
}

type BandProps = { rows: BotThreadRow[]; select: Select } & (
  | { section: 'waiting'; questions?: SessionEvent[] }
  | { section: 'working' }
  | { section: 'resolved'; more?: () => void }
)

function Band(props: BandProps) {
  const { section, rows, select } = props
  const folded = section === 'resolved'
  const animate = !useReducedEffectsMotion() && section === 'working'
  const present = useIsPresent()
  const [open, setOpen] = useState(!folded)
  const [first, setFirst] = useState(rows[0]?.id)
  if (folded && first !== rows[0]?.id) {
    setFirst(rows[0]?.id)
    if (rows.length && (!first || rows.some((row) => row.id === first))) setOpen(true)
  }
  const waiting = section === 'waiting'
  const questions = waiting ? props.questions : undefined
  const count = rows.length + (questions?.length ?? 0)
  const now = Date.now()
  const band = (
    <section aria-label={bands[section]} className={folded ? 'bot-history' : 'mb-3'} inert={!present}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-lg bg-ink/[0.04] px-2 text-[12.2px] text-ink-2 transition-colors hover:bg-ink/[0.07] dark:bg-ink/[0.06]">
        <ChevronRight size={12} aria-hidden className={`text-ink-3 motion-safe:transition-transform ${open ? 'rotate-90' : ''}`} />
        {waiting && !!count && <span className="size-[5px] rounded-full bg-amber-500" />}
        <span className="font-medium">{bands[section]}</span>
        <span className="text-[11.8px] text-ink-3 tabular-nums">{count}</span>
      </button>
      <div className={`bot-thread-band grid ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`} inert={!open}>
        <div className="min-h-0 overflow-hidden">
          <div className="relative pt-[5px] pb-0.5">
            {questions && <BotQuestions events={questions} />}
            {animate ? (
              <AnimatedList>
                {rows.map((row) => (
                  <AnimatedListItem key={row.id} className="bot-thread-row" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>
                    <ThreadRow row={row} select={select} now={now} />
                  </AnimatedListItem>
                ))}
              </AnimatedList>
            ) : rows.map((row) => (
              <div key={row.id} className="bot-thread-row"><ThreadRow row={row} select={select} now={now} /></div>
            ))}
            {!count && <p className="px-[9px] pt-2.5 pb-1.5 text-[12.2px] text-ink-3">{waiting ? 'Nothing waiting on you.' : 'No completed threads yet.'}</p>}
          </div>
          {folded && open && props.more && <motion.div onViewportEnter={props.more} />}
        </div>
      </div>
    </section>
  )
  if (!animate) return band
  return (
    <motion.div
      className="overflow-hidden"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
    >
      {band}
    </motion.div>
  )
}

function ThreadRow({ row, select, now }: { row: BotThreadRow; select: Select; now: number }) {
  const [open, setOpen] = useState(false)
  const waiting = row.section === 'waiting' && !!row.questions?.length
  return (
    <>
      <button
        type="button"
        data-worker={row.id}
        aria-expanded={waiting ? open : undefined}
        onClick={() => waiting ? setOpen(!open) : select(row)}
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-[9px] text-left transition-colors hover:bg-list-hover focus-visible:-outline-offset-2"
      >
        <span title={row.title} className="flex-1 truncate py-2.5 text-[13.3px] font-medium tracking-[-0.01em]">{row.title}</span>
        <time dateTime={row.updated_at} className="shrink-0 text-[11.5px] text-ink-3 tabular-nums">{relativeTime(row.updated_at, now)}</time>
        {waiting && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11.8px] font-medium text-ink-2">
            {open ? 'Hide' : 'Answer'}
            <ChevronRight size={12} aria-hidden className={open ? 'rotate-90' : ''} />
          </span>
        )}
      </button>
      {waiting && (
        <Collapse open={open}>
          <BotQuestions events={row.questions} />
          <button type="button" onClick={() => select(row)}
            className="mb-2 inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs text-ink-2 hover:bg-list-hover hover:text-ink">
            Open thread <ArrowUpRight size={12} aria-hidden />
          </button>
        </Collapse>
      )}
    </>
  )
}

export function BotQuestions({ events }: { events?: SessionEvent[] }) {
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
