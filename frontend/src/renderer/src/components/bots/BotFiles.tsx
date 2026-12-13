import { type CSSProperties, useState } from 'react'
import { BotSilhouette } from '@/components/bots/BotAvatar'
import { BotFileEditor } from '@/components/bots/BotFileEditor'
import type { Bot, BotFileName } from '@/lib/api/types'
import { BOT_COLORS, BOT_FILE_LABELS } from '@/lib/bots'

const CARDS: { name: BotFileName; about: string; shape: string }[] = [
  { name: 'BOTS.md', about: 'Who it is', shape: '-right-5 -rotate-10' },
  { name: 'MEMORY.md', about: 'What it knows', shape: '-left-5 -scale-x-100 rotate-10' },
]

export function BotFiles({ bot }: { bot: Bot }) {
  const [selected, setSelected] = useState<BotFileName>()
  return (
    <div className="grid grid-cols-2 gap-[9px]" style={{ '--bot': BOT_COLORS[bot.avatar.color] } as CSSProperties}>
      {CARDS.map(({ name, about, shape }) => (
        <button
          key={name}
          type="button"
          onClick={() => setSelected(name)}
          className="group relative flex min-h-[116px] cursor-pointer flex-col items-start gap-[3px] overflow-hidden rounded-xl bg-[color-mix(in_oklab,var(--bot)_10%,var(--color-bg))] px-3 py-3.5 text-left inset-ring-1 inset-ring-(--bot)/11 hover:bg-[color-mix(in_oklab,var(--bot)_15%,var(--color-bg))] focus-visible:bg-[color-mix(in_oklab,var(--bot)_15%,var(--color-bg))] motion-safe:transition-[background-color,scale] motion-safe:active:scale-[0.985] @[325px]:px-3.5"
        >
          <span className="text-[14px] leading-[19px] font-semibold tracking-[-0.016em] text-ink">{BOT_FILE_LABELS[name]}</span>
          <span className="text-[12.5px] leading-[17px] tracking-[-0.008em] text-ink/70">{about}</span>
          <span
            aria-hidden
            className={`pointer-events-none absolute -bottom-[38px] opacity-27 group-hover:opacity-36 group-focus-visible:opacity-36 motion-safe:transition-[translate,opacity] motion-safe:duration-175 motion-safe:ease-out motion-safe:group-hover:-translate-y-[3px] motion-safe:group-focus-visible:-translate-y-[3px] ${shape}`}
          >
            <BotSilhouette avatar={bot.avatar} size={94} />
          </span>
        </button>
      ))}
      {selected ? <BotFileEditor bot={bot} name={selected} onClose={() => setSelected(undefined)} /> : null}
    </div>
  )
}
