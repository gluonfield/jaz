import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Pause, Play } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useUpdateProject } from '@/components/projects/projectMutations'
import { Button } from '@/components/ui/Button'
import { MenuRow, Popover } from '@/components/ui/Popover'
import { botsQuery } from '@/lib/api/bots'
import type { Project, ProjectCoordinator as Coordinator, ProjectInput } from '@/lib/api/projects'
import type { BotAvatar as Avatar } from '@/lib/api/types'
import { workerNarration } from '@/lib/projectOverview'
import { keys } from '@/lib/query/keys'

const FALLBACK_AVATAR: Avatar = { shape: 'circle', color: 'blue' }
const PAUSED = 'Paused. Routines wait.'

function coordinatorLine(coordinator: Coordinator, paused: boolean): string {
  if (paused) return PAUSED
  if (coordinator.status === 'running') return workerNarration(coordinator.worker)
  if (coordinator.status === 'error') return 'Its last turn failed'
  return coordinator.preview || 'Idle'
}

// The bot that runs the project, and the switch that pauses its routines.
export function ProjectCoordinator({ project, coordinator, canEdit }: { project: Project; coordinator?: Coordinator | null; canEdit: boolean }) {
  const queryClient = useQueryClient()
  const update = useUpdateProject(project.id)
  const bots = useQuery({ ...botsQuery, enabled: canEdit })
  const [picking, setPicking] = useState(false)
  const paused = project.paused ?? false
  const save = (input: ProjectInput) =>
    update.mutate(input, { onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.projectOverview(project.id) }) })
  const choices = (bots.data ?? []).filter((bot) => bot.kind === 'bot')
  const working = coordinator?.status === 'running' && !paused

  const picker = (trigger: ReactNode) => (
    <Popover open={picking} onClose={() => setPicking(false)} placement="below" trigger={trigger}>
      <div role="menu" aria-label="Coordinator" className="max-h-72 overflow-y-auto">
        {choices.map((bot) => (
          <MenuRow
            key={bot.id}
            role="menuitemradio"
            selected={bot.id === coordinator?.bot_id}
            onClick={() => {
              setPicking(false)
              if (bot.id !== coordinator?.bot_id) save({ coordinator_bot_id: bot.id })
            }}
          >
            <span className="flex items-center gap-2">
              <BotAvatar avatar={bot.avatar} size={16} />
              <span className="truncate">{bot.name}</span>
            </span>
          </MenuRow>
        ))}
        {choices.length === 0 ? <p className="px-2.5 py-1.5 text-[12px] text-ink-3">Create a bot first.</p> : null}
        {coordinator ? (
          <MenuRow
            role="menuitem"
            onClick={() => {
              setPicking(false)
              save({ coordinator_bot_id: '' })
            }}
          >
            No coordinator
          </MenuRow>
        ) : null}
      </div>
    </Popover>
  )

  return (
    <div className="flex flex-wrap items-center gap-2.5 rounded-card bg-bg px-3 py-2.5 shadow-(--shadow-workspace)">
      {coordinator ? (
        <Link to="/bots/$botId" params={{ botId: coordinator.bot_id }} className="flex min-h-10 min-w-0 flex-[1_1_8rem] items-center gap-2.5 rounded-control">
          <BotAvatar avatar={coordinator.avatar ?? FALLBACK_AVATAR} size={28} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-medium text-ink">{coordinator.name}</span>
            <span className="flex items-center gap-1.5 text-[12px] text-ink-3">
              {working ? <span aria-hidden className="project-breathe size-1.5 shrink-0 rounded-full bg-running" /> : null}
              <span className="line-clamp-2">{coordinatorLine(coordinator, paused)}</span>
            </span>
          </span>
        </Link>
      ) : (
        <p className="min-w-0 flex-1 text-[13px] text-ink-3">{paused ? PAUSED : 'No bot runs this project yet.'}</p>
      )}
      {canEdit ? (
        <div className="flex shrink-0 items-center gap-1">
          {picker(
            <Button variant={coordinator ? 'ghost' : 'secondary'} size="sm" aria-haspopup="menu" aria-expanded={picking} onClick={() => setPicking((open) => !open)}>
              {coordinator ? 'Change' : 'Choose a coordinator'}
            </Button>,
          )}
          <Button variant="ghost" size="sm" aria-pressed={paused} onClick={() => save({ paused: !paused })}>
            {paused ? <Play size={13} /> : <Pause size={13} />}
            {paused ? 'Resume' : 'Pause'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
