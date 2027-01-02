import { Check, ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { SessionProgressPopover } from '@/components/session/SessionProgressPopover'
import { type LivePlan, taskStepState } from '@/lib/taskSurface'

export function SessionPlanPopover({ plan, children }: { plan: LivePlan; children: ReactNode }) {
  const trigger = (
    <>
      {children}
      <span role="status" className="live-shimmer min-w-0 truncate [--live-shimmer-duration:3.5s]">{plan.activeText}</span>
      <ChevronDown size={12} aria-hidden className="shrink-0 motion-safe:transition-transform group-aria-expanded:rotate-180" />
    </>
  )
  return (
    <SessionProgressPopover variant="plan" triggerContent={trigger}>
      {plan.entries.map((entry, index) => {
        const state = taskStepState(entry)
        return (
          <li
            key={index}
            aria-current={state === 'active' ? 'step' : undefined}
            className="grid min-h-[27px] grid-cols-[14px_minmax(0,1fr)] items-start gap-2 px-[9px] py-1 text-[13px] leading-[19px]"
          >
            <span aria-hidden className="grid h-[19px] place-items-center">
              {state === 'completed' && <Check size={12} strokeWidth={2.3} />}
              {state === 'active' && <span className="size-1 rounded-full bg-current" />}
            </span>
            <span className={`wrap-anywhere ${state === 'active' ? 'live-shimmer font-semibold' : state === 'completed' ? '' : 'text-ink-3'}`}>
              {state === 'completed' && <span className="sr-only">Completed: </span>}
              {entry.content}
            </span>
          </li>
        )
      })}
    </SessionProgressPopover>
  )
}
