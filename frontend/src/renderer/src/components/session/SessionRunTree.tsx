import { ChevronRight } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { SessionProgressPopover } from '@/components/session/SessionProgressPopover'
import type { WorkingRun, WorkingRuns } from '@/lib/workingRuns'

function elapsed(start: number | undefined, now: number) {
  if (!start || start < 0 || start > now) return ''
  const seconds = Math.floor((now - start) / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

export function SessionRunTree({ runs, now, children }: { runs: WorkingRuns; now: number; children: ReactNode }) {
  const trigger = (
    <>
      {children}
      <span role="status" className="tabular-nums">
        <span className="sr-only">Working, </span>
        {runs.count} {runs.count === 1 ? 'subagent' : 'subagents'}
      </span>
    </>
  )
  return (
    <SessionProgressPopover variant="runs" triggerContent={trigger}>
      {runs.roots.map((run) => <RunRow key={run.key} run={run} now={now} />)}
    </SessionProgressPopover>
  )
}

function RunRow({ run, now }: { run: WorkingRun; now: number }) {
  const [expanded, setExpanded] = useState(true)
  const branch = run.children.length > 0
  const time = elapsed(run.startedAt, now)
  const row = (
    <>
      {!branch || expanded ? (
        <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 shrink-0 fill-current text-ink">
          <path d="M8 0Q9 7 16 8Q9 9 8 16Q7 9 0 8Q7 7 8 0Z" />
        </svg>
      ) : <ChevronRight size={14} className="shrink-0" aria-hidden />}
      <span className="min-w-0 flex-1 truncate" title={run.title}>{run.title}</span>
      {time && <span className="shrink-0 text-xs tabular-nums">{time}</span>}
    </>
  )
  const layout = 'flex h-7 w-full items-center gap-2 text-left text-[13px] text-ink-2'
  return (
    <li>
      {branch ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className={`${layout} cursor-pointer rounded-sm hover:bg-surface-2 focus-visible:outline-ink-3`}
        >
          {row}
        </button>
      ) : <div className={layout}>{row}</div>}
      {branch && expanded && (
        <ul className="session-run-children">
          {run.children.map((child) => <RunRow key={child.key} run={child} now={now} />)}
        </ul>
      )}
    </li>
  )
}
