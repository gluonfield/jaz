import { Fingerprint, List, Pencil, Repeat } from 'lucide-react'
import { useId, useState } from 'react'
import { BotActivity } from '@/components/bots/BotActivity'
import { BotAgentSettings } from '@/components/bots/BotAgentSettings'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { BotFiles } from '@/components/bots/BotFiles'
import { BotNameInput } from '@/components/bots/BotNameInput'
import { BotRoutines } from '@/components/bots/BotRoutines'
import { useUpdateBot } from '@/components/bots/useUpdateBot'
import { SidePanelShell } from '@/components/session/SidePanelShell'
import type { ThreadDetailsView } from '@/components/session/ThreadView'
import { Popover } from '@/components/ui/Popover'
import type { Bot, BotColor } from '@/lib/api/types'
import { BOT_COLORS, BOT_SHAPES, botMood } from '@/lib/bots'
import { useIsCloudViewer } from '@/lib/cloudSession'

const TABS = { Activity: List, Routines: Repeat, Identity: Fingerprint }
const NAMES = Object.keys(TABS) as (keyof typeof TABS)[]

export function BotDetails({ bot, focusName, agentSession, working }: { bot: Bot; focusName: boolean } & ThreadDetailsView) {
  const [tab, setTab] = useState<keyof typeof TABS>('Activity')
  const id = useId()
  return (
    <SidePanelShell>
      <header className="flex shrink-0 items-center gap-3 px-5 pt-4 pb-3">
        <AvatarEditor bot={bot} />
        <BotNameInput
          key={bot.id}
          bot={bot}
          autoFocus={focusName}
          className="min-h-10 w-full truncate rounded-md px-1 text-[22px] leading-7 font-semibold tracking-[-0.028em] hover:bg-list-hover focus:bg-list-hover"
        />
      </header>
      <div
        role="tablist"
        aria-label="Bot details"
        className="mx-5 flex shrink-0 items-center gap-1 overflow-x-auto border-b border-ink/10 pb-1 [scrollbar-width:none]"
        onKeyDown={(event) => {
          const index = NAMES.indexOf(tab)
          const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: -1 }[event.key]
          if (next === undefined) return
          event.preventDefault()
          const name = NAMES[(next + NAMES.length) % NAMES.length]
          setTab(name)
          document.getElementById(id + name)?.focus()
        }}
      >
        {NAMES.map((name) => {
          const Icon = TABS[name]
          return (
            <button
              key={name}
              id={id + name}
              type="button"
              role="tab"
              aria-label={name}
              title={name}
              aria-selected={name === tab}
              aria-controls={id}
              tabIndex={name === tab ? 0 : -1}
              onClick={() => setTab(name)}
              className="flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-ink-2 transition-colors duration-150 hover:bg-list-hover hover:text-ink aria-selected:bg-primary-soft aria-selected:text-primary-strong"
            >
              <Icon size={14} aria-hidden className="shrink-0" />
              <span
                aria-hidden
                className="text-[12px] font-medium"
              >
                {name}
              </span>
            </button>
          )
        })}
      </div>
      <div
        key={bot.id + tab}
        role="tabpanel"
        id={id}
        aria-labelledby={id + tab}
        className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-7"
      >
        {tab === 'Activity' ? (
          <BotActivity bot={bot} />
        ) : tab === 'Routines' ? (
          <BotRoutines bot={bot} />
        ) : (
          <div className="flex flex-col gap-[18px]">
            <BotFiles bot={bot} />
            <BotAgentSettings bot={bot} agentSession={agentSession} working={working} />
          </div>
        )}
      </div>
    </SidePanelShell>
  )
}

// Shapes wear the current color and colors the current shape, so every pick
// previews exactly what it sets.
function AvatarEditor({ bot }: { bot: Bot }) {
  const isViewer = useIsCloudViewer()
  const [open, setOpen] = useState(false)
  const update = useUpdateBot(bot.id)
  const { avatar } = bot
  if (isViewer) {
    return (
      <div className="grid size-12 place-items-center rounded-full">
        <BotAvatar avatar={avatar} size={44} mood={botMood(bot)} live />
      </div>
    )
  }
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      placement="below"
      trigger={
        <button
          type="button"
          aria-label="Change face"
          title="Change face"
          onClick={() => setOpen((value) => !value)}
          className="group relative grid size-12 cursor-pointer place-items-center rounded-full motion-safe:transition-transform motion-safe:duration-150 motion-safe:hover:scale-[1.03] motion-safe:active:scale-[0.97]"
        >
          <BotAvatar avatar={avatar} size={44} mood={botMood(bot)} live />
          <span className="absolute right-0 bottom-0 grid size-6 place-items-center rounded-full border border-border bg-surface text-ink-2 shadow-sm transition-opacity duration-150 pointer-fine:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
            <Pencil size={12} aria-hidden />
          </span>
        </button>
      }
    >
      <div className="flex w-60 flex-col gap-2 p-1">
        <div className="grid grid-cols-4 gap-1">
          {BOT_SHAPES.map((shape) => (
            <button
              key={shape}
              type="button"
              aria-label={shape}
              aria-pressed={shape === avatar.shape}
              onClick={() => update.mutate({ avatar: { ...avatar, shape } })}
              className={`grid h-12 place-items-center rounded-[8px] transition-colors duration-150 hover:bg-list-hover ${
                shape === avatar.shape ? 'bg-list-active' : ''
              }`}
            >
              <BotAvatar avatar={{ ...avatar, shape }} size={34} />
            </button>
          ))}
        </div>
        <div className="grid grid-cols-6 gap-1 border-t border-border pt-2">
          {(Object.keys(BOT_COLORS) as BotColor[]).map((color) => (
            <button
              key={color}
              type="button"
              aria-label={color}
              aria-pressed={color === avatar.color}
              onClick={() => update.mutate({ avatar: { ...avatar, color } })}
              className={`grid h-9 place-items-center rounded-[8px] transition-colors duration-150 hover:bg-list-hover ${
                color === avatar.color ? 'bg-list-active' : ''
              }`}
            >
              <BotAvatar avatar={{ ...avatar, color }} size={24} />
            </button>
          ))}
        </div>
      </div>
    </Popover>
  )
}
