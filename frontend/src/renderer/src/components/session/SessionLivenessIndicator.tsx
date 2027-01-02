import { CircleAlert } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { WorkingMatrix } from '@/components/ui/WorkingMatrix'
import { agentLabel } from '@/lib/agentLabel'
import { formatDuration } from '@/lib/format/time'
import { deriveSessionRunSignal, latestEventTimeISO } from '@/lib/sessionLiveness'
import type { LivePlan } from '@/lib/taskSurface'
import { SessionPlanPopover } from '@/components/session/SessionPlanPopover'
import { SessionProgressPopover } from '@/components/session/SessionProgressPopover'
import { SessionRunTree } from '@/components/session/SessionRunTree'
import type { WorkingRun } from '@/lib/workingRuns'

function detailFor(stale: boolean, ageMs: number | undefined, retrying: boolean): string {
  const age = formatDuration(ageMs)
  if (retrying) return age ? `- ${age} ago` : ''
  return stale ? `no updates for ${age}` : ''
}

export type TurnActivity = 'starting' | 'thinking' | 'writing' | 'working'

// The matrix ripples out with each step of work, scans while a reply streams
// and flickers while the agent thinks.
const PATTERN = { starting: 'ripple', working: 'ripple', writing: 'scan', thinking: 'think' } as const satisfies Record<TurnActivity, string>

export function SessionLivenessIndicator({
  agent,
  running,
  activity = 'working',
  retrying,
  activeOperation,
  plan,
  runs,
  updatedAt,
  lastActivityAt,
}: {
  agent?: string
  running: boolean
  activity?: TurnActivity
  retrying?: string
  activeOperation?: string
  plan?: LivePlan
  runs?: { roots: WorkingRun[]; count: number }
  updatedAt: string
  lastActivityAt?: string
}) {
  const [, setTick] = useState(0)
  const now = Date.now()
  const lastUpdate = latestEventTimeISO(lastActivityAt, plan?.updatedAt)
  const { signal, ageMs } = deriveSessionRunSignal({
    running,
    updatedAt,
    lastActivityAt: lastUpdate,
    now,
  })

  useEffect(() => {
    if (signal === 'idle') return
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000)
    return () => window.clearInterval(timer)
  }, [signal])

  const stale = signal === 'stale'
  const alert = stale || Boolean(retrying)
  const detail = detailFor(stale, ageMs, Boolean(retrying))
  const label = retrying || livenessLabel(agent, activeOperation, stale, activity)
  const showPlan = plan && !alert && activeOperation !== 'compact' && activity !== 'starting'
  const matrix = <WorkingMatrix size={14} pattern={showPlan ? PATTERN.working : PATTERN[activity]} step={lastUpdate} />
  const showCount = runs && runs.count > 0
  const showStatus = !showCount || alert || activeOperation === 'compact' || activity === 'starting' || activity === 'thinking'

  return (
    <AnimatePresence initial={false}>
      {signal !== 'idle' ? (
        <motion.div
          role={showPlan || showCount ? undefined : 'status'}
          initial={{ opacity: 0, y: 4, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 4, scale: 0.98 }}
          transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
          className={`flex w-fit max-w-full items-center gap-1.5 text-sm leading-5 ${alert ? 'text-danger' : 'text-ink-3'}`}
        >
          {showPlan ? (
            <SessionPlanPopover plan={plan}>{matrix}</SessionPlanPopover>
          ) : showStatus && (
            <>
              {alert ? <CircleAlert className="size-3.5 shrink-0" aria-hidden /> : matrix}
              <span className="min-w-0 truncate">{label}</span>
              {detail ? <span className="shrink-0 tabular-nums">{detail}</span> : null}
            </>
          )}
          {showCount && (
            <SessionProgressPopover variant="runs" triggerContent={
              <>
                {!showStatus && !showPlan && matrix}
                <span role="status" className="tabular-nums">
                  <span className="sr-only">Working, </span>
                  {runs.count} {runs.count === 1 ? 'subagent' : 'subagents'}
                </span>
              </>
            }>
              {runs.roots.map((run) => <SessionRunTree key={run.key} run={run} now={now} />)}
            </SessionProgressPopover>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

function livenessLabel(agent: string | undefined, activeOperation: string | undefined, stale: boolean, activity: TurnActivity): string {
  if (activeOperation === 'compact') {
    return stale ? 'Compaction is still marked running' : 'Compacting'
  }
  if (stale) return `${agentLabel(agent)} is still marked running`
  if (activity === 'starting') return `Starting ${agentLabel(agent)}`
  return activity === 'thinking' ? 'Thinking' : 'Working'
}
