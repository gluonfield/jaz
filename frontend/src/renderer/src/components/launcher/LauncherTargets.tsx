import { Ellipsis, SquarePen } from 'lucide-react'
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useEffectEvent, useState } from 'react'
import { AgentLogo, hasAgentLogo } from '@/components/acp/AgentLogo'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { MenuRow, MenuSearch, Popover } from '@/components/ui/Popover'
import type { Bot } from '@/lib/api/types'
import { BOT_COLORS, pinOrder } from '@/lib/bots'

const FACES = 4
const RECENT = 6

// The launcher's pill material on the glass, shown on hover and while pressed.
const hover = 'hover:bg-white/55 focus-visible:bg-white/55 dark:hover:bg-white/8 dark:focus-visible:bg-white/8'
const pressed = 'bg-white/85 shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.1)] dark:bg-white/16 dark:shadow-[inset_0_0_0_0.5px_rgb(255_255_255/0.14)]'

const recency = (a: Bot, b: Bot) => Date.parse(b.updated_at) - Date.parse(a.updated_at)

// Where the launcher sends: New task, which the model pill stands for until a
// bot is chosen and then shows as its agent's logo; the first four pinned
// bots' faces, the chosen bot opened into a chip; and ⋯ to find the rest.
// ⌘1–4 pick the faces and ⌘0 goes back to New task, as a click on the chosen
// bot does.
export function LauncherTargets({ bots, target, agent, onTarget, onDone, disabled }: {
  bots: Bot[]
  target?: Bot
  agent: string
  onTarget: (bot?: Bot) => void
  onDone: () => void
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const faces = pinOrder(bots).slice(0, FACES).map((id) => bots.find((bot) => bot.id === id)!)
  const shown = target && !faces.includes(target) ? [...faces, target] : faces
  const rest = bots.filter((bot) => !faces.includes(bot))
  const needle = query.trim().toLowerCase()
  const rows = needle ? bots.filter((bot) => bot.name.toLowerCase().includes(needle)) : rest.toSorted(recency).slice(0, RECENT)

  const close = () => {
    setOpen(false)
    setQuery('')
    setActive(0)
    onDone()
  }
  const choose = (bot?: Bot) => {
    close()
    onTarget(bot)
  }

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    // An open menu, such as the model's, keeps the keyboard.
    if (disabled || !(event.metaKey || event.ctrlKey) || !/^[0-4]$/.test(event.key) || (event.target as Element).closest('[data-escape-surface]')) return
    const index = Number(event.key)
    if (index > faces.length) return
    event.preventDefault()
    choose(faces[index - 1])
  })
  useEffect(() => {
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  const onSearchKey = (event: ReactKeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), rows.length - 1))
    } else if (event.key === 'Enter' && rows[active]) {
      event.preventDefault()
      choose(rows[active])
    }
  }

  if (!bots.length) return null
  return (
    <div role="group" aria-label="Send to" className={`flex min-w-0 items-center transition-[padding] duration-200 ease-out ${target ? '' : 'pl-1.5'}`}>
      <button
        type="button"
        inert={!target}
        aria-label="New task"
        aria-keyshortcuts="Meta+0"
        title="New task ⌘0"
        disabled={disabled}
        onClick={() => choose(undefined)}
        className={`grid h-[30px] shrink-0 place-items-center overflow-hidden rounded-full text-ink-2 outline-none transition-[width,opacity,background-color] duration-200 ease-out ${target ? `w-[30px] ${hover}` : 'w-0 opacity-0'}`}
      >
        {hasAgentLogo(agent) ? <AgentLogo agent={agent} size={15} /> : <SquarePen size={14} />}
      </button>
      {shown.map((bot) => {
        const chosen = bot === target
        const index = faces.indexOf(bot) + 1
        return (
          <button
            key={bot.id}
            type="button"
            aria-label={bot.name}
            aria-pressed={chosen}
            aria-keyshortcuts={index ? `Meta+${index}` : undefined}
            title={index ? `${bot.name} ⌘${index}` : bot.name}
            disabled={disabled}
            onClick={() => choose(chosen ? undefined : bot)}
            style={chosen ? { backgroundColor: `color-mix(in oklab, ${BOT_COLORS[bot.avatar.color]} 26%, transparent)` } : undefined}
            className={`grid h-[30px] min-w-0 shrink-0 items-center rounded-full outline-none transition-[grid-template-columns,background-color] duration-200 ease-out ${chosen ? 'grid-cols-[30px_1fr]' : `grid-cols-[30px_0fr] ${hover}`}`}
          >
            <span className="grid place-items-center">
              <BotAvatar avatar={bot.avatar} size={22} />
            </span>
            <span className="min-w-0 overflow-hidden" aria-hidden>
              <span className="block max-w-40 truncate pr-3 text-left text-[13px] font-medium text-ink">{bot.name}</span>
            </span>
          </button>
        )
      })}
      {rest.length ? (
        <Popover
          open={open}
          onClose={close}
          trigger={
            <button
              type="button"
              aria-label="More bots"
              title="More bots"
              aria-expanded={open}
              disabled={disabled}
              onClick={() => (open ? close() : setOpen(true))}
              className={`grid size-[30px] place-items-center rounded-full text-ink-2 outline-none transition-colors duration-150 ${open ? pressed : hover}`}
            >
              <Ellipsis size={16} />
            </button>
          }
        >
          <div className="w-56" onKeyDown={onSearchKey}>
            <MenuSearch
              label="Find a bot"
              value={query}
              onChange={(value) => {
                setQuery(value)
                setActive(0)
              }}
            />
            {needle ? null : <p className="px-2.5 py-1 text-[11px] font-medium text-ink-3">Recent</p>}
            {rows.map((bot, index) => (
              <div key={bot.id} onMouseMove={() => setActive(index)}>
                <MenuRow role="menuitemradio" selected={bot === target} active={index === active} onClick={() => choose(bot)}>
                  <span className="flex items-center gap-2">
                    <BotAvatar avatar={bot.avatar} size={18} />
                    {bot.name}
                  </span>
                </MenuRow>
              </div>
            ))}
            {needle && !rows.length ? <p className="flex h-7 items-center px-2.5 text-[12.5px] text-ink-3">No matching bots</p> : null}
          </div>
        </Popover>
      ) : null}
    </div>
  )
}
