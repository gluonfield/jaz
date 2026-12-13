import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { BotRoutineModal } from '@/components/bots/BotRoutineModal'
import { loopTiming } from '@/components/loops/schedule'
import { botRoutinesQuery, loopTone } from '@/lib/api/loops'
import type { Bot, Loop } from '@/lib/api/types'
import { hasTime, messageTime } from '@/lib/format/time'

export function BotRoutines({ bot }: { bot: Bot }) {
  const [selected, setSelected] = useState<string>()
  const routines = useQuery(botRoutinesQuery(bot.id))
  if (routines.isPending) return <p className="text-[13px] text-ink-3">Loading routines…</p>
  if (!routines.data) return <p role="alert" className="text-[13px] text-danger">Couldn’t load routines.</p>
  if (!routines.data.length) return <p className="text-[13px] text-ink-3">Ask {bot.name} to schedule something.</p>
  const active = routines.data.find((loop) => loop.id === selected)
  return (
    <div className="flex flex-col">
      {routines.data.map((loop) => (
        <RoutineRow key={loop.id} loop={loop} onOpen={() => setSelected(loop.id)} />
      ))}
      {active ? <BotRoutineModal bot={bot} loop={active} onClose={() => setSelected(undefined)} /> : null}
    </div>
  )
}

function RoutineRow({ loop, onOpen }: { loop: Loop; onOpen: () => void }) {
  const paused = loop.status === 'paused'
  const tone = loopTone(loop.last_run_status, loop.status)
  const when = loopTiming(loop) || (hasTime(loop.next_run_at) ? `Next ${messageTime(loop.next_run_at)}` : loop.schedule.expr)
  return (
    <button
      type="button"
      onClick={onOpen}
      className="-mx-[11px] flex cursor-pointer flex-col gap-0.5 rounded-lg px-[11px] py-2.5 text-left tracking-[-0.01em] wrap-anywhere transition-colors hover:bg-list-hover active:bg-list-active"
    >
      <span className={`text-[14px] leading-5 font-medium text-pretty ${paused ? 'text-ink-2' : 'text-ink'}`}>{loop.name}</span>
      <span className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] leading-[18px] text-pretty text-ink-2 tabular-nums">
        <span>{when}</span>
        {loop.blocked ? <span className="text-danger" title={loop.blocked}>Not starting</span> : null}
        {paused ? <span className="text-accent-strong">Paused</span> : null}
        {tone === 'running' ? <span className="text-running">{loop.last_run_status === 'starting' ? 'Queued' : 'Running now'}</span> : null}
        {tone === 'failed' ? <span className="text-danger">Last run failed</span> : null}
      </span>
    </button>
  )
}
