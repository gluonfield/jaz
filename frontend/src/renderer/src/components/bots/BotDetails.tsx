import { useQuery } from '@tanstack/react-query'
import { AnimatePresence } from 'motion/react'
import { botThreadsQuery } from '@/lib/api/bots'
import { Image, List, Pencil, Repeat, User } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { BotThread, BotThreads } from './BotThreads'
import { BotArtifacts } from '@/components/bots/BotArtifacts'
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

const TABS = { Tasks: List, Artifacts: Image, Routines: Repeat, Identity: User }
const NAMES = Object.keys(TABS) as (keyof typeof TABS)[]

export function BotDetails({ bot, focusName, ...view }: { bot: Bot; focusName: boolean } & ThreadDetailsView) {
  const [tab, setTab] = useState<keyof typeof TABS>(focusName ? 'Identity' : 'Tasks')
  const [limit, setLimit] = useState(50)
  const threads = useQuery({ ...botThreadsQuery(bot.id, limit), enabled: tab === 'Tasks' })
  const [selected, select] = useState<string>()
  const current = threads.data?.threads.find((row) => row.id === selected)
  const list = useRef<HTMLDivElement>(null)
  const restore = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (selected || !restore.current) return
    const row = list.current?.querySelector<HTMLElement>('[data-worker="' + CSS.escape(restore.current) + '"]')
    const target = row && !row.closest('[inert]') ? row : list.current?.querySelector<HTMLElement>('[aria-selected=true]')
    target?.focus({ preventScroll: true })
    restore.current = undefined
  }, [selected])
  const id = useId()
  return (
    <div className="bot-details relative h-full" data-reading={!!selected}>
      <div ref={list} className="bot-main absolute inset-y-0 right-0" inert={!!selected}>
        <SidePanelShell className="@container">
          <header className="flex shrink-0 flex-col items-center gap-1.5 px-5 pt-5 pb-3 text-center">
            <AvatarEditor bot={bot} />
            <BotNameInput
              key={bot.id}
              bot={bot}
              autoFocus={focusName}
              className="w-full truncate rounded-md px-1 text-center text-[17px] leading-6 font-semibold tracking-[-0.028em] hover:bg-list-hover focus:bg-list-hover"
            />
          </header>
          <div
            role="tablist"
            aria-label="Bot details"
            className="mx-4 flex shrink-0 self-center rounded-full bg-surface p-[3px]"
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
                  className="group relative flex h-8 cursor-pointer items-center justify-center gap-[5px] rounded-full px-2 @min-[390px]:px-2.5 text-ink-2 before:absolute before:inset-x-0 before:-inset-y-0.5 hover:text-ink aria-selected:bg-bg aria-selected:text-ink aria-selected:shadow-xs transition-[color,background-color] duration-150 dark:aria-selected:bg-surface-2"
                >
                  <Icon size={13} aria-hidden strokeWidth={1.75} className="shrink-0" />
                  <span
                    aria-hidden
                    className="text-[12px] font-medium @max-[365px]:hidden @max-[365px]:group-aria-selected:inline"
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
            className="min-h-0 flex-1 overflow-y-auto px-[18px] pt-3.5 pb-5"
          >
            {tab === 'Tasks' ? (
              threads.data ? <BotThreads page={threads.data} select={select} more={() => setLimit(limit + 50)} /> :
                <p className="p-2 text-[13px] text-ink-3">{threads.isPending ? 'Loading threads…' : 'Couldn’t load threads.'}</p>
            ) : tab === 'Artifacts' ? (
              <BotArtifacts {...view} />
            ) : tab === 'Routines' ? (
              <BotRoutines bot={bot} />
            ) : (
              <div className="flex flex-col gap-[18px]">
                <BotFiles bot={bot} />
                <BotAgentSettings bot={bot} agentSession={view.agentSession} working={view.working} />
              </div>
            )}
          </div>
        </SidePanelShell>
      </div>
      <AnimatePresence initial={false}>
        {selected && <BotThread key={selected} id={selected} row={current} back={() => {
          restore.current = selected
          select(undefined)
        }} />}
      </AnimatePresence>
    </div>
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
      <div className="grid size-[72px] place-items-center rounded-full">
        <BotAvatar avatar={avatar} size={64} mood={botMood(bot)} live />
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
          aria-expanded={open}
          title="Change face"
          onClick={() => setOpen((value) => !value)}
          className="group relative grid size-[72px] cursor-pointer place-items-center rounded-full motion-safe:transition-transform motion-safe:duration-150 motion-safe:hover:scale-[1.03] motion-safe:active:scale-[0.97]"
        >
          <BotAvatar avatar={avatar} size={64} mood={botMood(bot)} live />
          <span className="absolute right-0 bottom-0 grid size-6 place-items-center rounded-full border border-border bg-surface text-ink-2 shadow-sm">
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
