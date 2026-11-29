import { CalendarDays, Check, FileText, type LucideIcon, Mail, MessageCircle } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { Input } from '@/components/ui/Input'
import type { Bot } from '@/lib/api/types'
import { BOT_COLORS } from '@/lib/bots'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

// Where the bot's work comes from, and the curve each piece takes from there
// to the bot, in the stage's 440×170 space with the bot at its middle.
const SOURCES = (
  [
    { icon: Mail, at: [54, 34], curve: '110 34, 150 56, 180 76' },
    { icon: CalendarDays, at: [386, 34], curve: '330 34, 290 56, 260 76' },
    { icon: FileText, at: [30, 128], curve: '90 128, 140 112, 180 96' },
    { icon: MessageCircle, at: [410, 128], curve: '350 128, 300 112, 260 96' },
  ] satisfies { icon: LucideIcon; at: [number, number]; curve: string }[]
).map(({ curve, ...source }) => ({ ...source, path: `M ${source.at[0]} ${source.at[1]} C ${curve}` }))

const BOT = 88
// One piece of work takes two beats: a beat on its way in, a beat being done.
const BEAT = 1150

const FLIGHT = { duration: BEAT / 1000, ease: 'easeInOut' } as const
const FADE = { ...FLIGHT, times: [0, 0.15, 0.85, 1] }

// The bot every install starts with, at work while it is named: pieces of
// work fly in from the sides, it catches each, hops through it, and cheers it
// done in a ring of sparks, its face following the cursor all the while. A
// name left alone or emptied keeps the one the bot has.
export function BotName({
  bot,
  name,
  onNameChange,
}: {
  bot: Pick<Bot, 'name' | 'avatar'>
  name?: string
  onNameChange: (name: string) => void
}) {
  const reduced = useReducedEffectsMotion()
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setBeat((value) => value + 1), BEAT)
    return () => window.clearInterval(timer)
  }, [])
  const piece = Math.floor(beat / 2)
  const working = beat % 2 === 1
  const source = SOURCES[piece % SOURCES.length]
  const color = BOT_COLORS[bot.avatar.color]
  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative h-[170px] w-[440px]">
        <svg aria-hidden viewBox="0 0 440 170" className="absolute inset-0 text-ink/25">
          {SOURCES.map(({ path }) => (
            <motion.path
              key={path}
              d={path}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeDasharray="0 6"
              animate={reduced ? undefined : { strokeDashoffset: [0, -12] }}
              transition={{ duration: 1.2, repeat: Infinity, ease: 'linear' }}
            />
          ))}
        </svg>
        {SOURCES.map(({ icon: Icon, at }, index) => (
          <motion.span
            key={index}
            aria-hidden
            className="absolute -ml-4 -mt-4 grid size-8 place-items-center rounded-[10px] bg-surface text-ink-2"
            style={{ left: at[0], top: at[1] }}
            initial={reduced ? false : { scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', bounce: 0.45, duration: 0.6, delay: 0.25 + index * 0.08 }}
          >
            <Icon size={15} />
          </motion.span>
        ))}
        {reduced || working ? null : (
          <motion.span
            key={piece}
            aria-hidden
            className="absolute left-0 top-0 grid size-6 place-items-center rounded-[7px] bg-ink text-bg shadow-[0_4px_12px_-4px_rgb(0_0_0/0.4)]"
            style={{ offsetPath: `path('${source.path}')`, offsetRotate: '0deg' }}
            initial={{ offsetDistance: '0%', opacity: 0, scale: 0.6 }}
            animate={{ offsetDistance: '100%', opacity: [0, 1, 1, 0], scale: [0.6, 1, 1, 0.5] }}
            transition={{ ...FLIGHT, opacity: FADE, scale: FADE }}
          >
            <source.icon size={12} />
          </motion.span>
        )}
        <motion.div
          className="absolute left-1/2 top-1/2 -translate-1/2"
          style={{ width: BOT, height: BOT }}
          initial={reduced ? false : { scale: 0.3, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: 'spring', bounce: 0.5, duration: 0.7 }}
        >
          <BotAvatar avatar={bot.avatar} size={BOT} live mood={working ? 'working' : 'idle'} completion={String(piece)} />
          {reduced || !working ? null : (
            <motion.span
              key={piece}
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-full border-2"
              style={{ borderColor: color }}
              initial={{ scale: 0.9, opacity: 0.6 }}
              animate={{ scale: 1.5, opacity: 0 }}
              transition={{ duration: 0.8, ease: 'easeOut' }}
            />
          )}
          {reduced || working || !piece ? null : <Done key={piece} color={color} />}
        </motion.div>
      </div>
      <div className="w-[200px]">
        <Input
          value={name ?? bot.name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={bot.name}
          maxLength={20}
          autoComplete="off"
          spellCheck={false}
          aria-label="Bot name"
          className="text-center font-medium"
        />
      </div>
    </div>
  )
}

// A piece of work done: a ring of sparks in the bot's colour, and a tick that
// lifts off its head.
function Done({ color }: { color: string }) {
  const radius = BOT * 0.8
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0">
      {Array.from({ length: 8 }, (_, index) => {
        const angle = (index / 8) * Math.PI * 2
        return (
          <motion.span
            key={index}
            className="absolute left-1/2 top-1/2 -ml-[3px] -mt-[3px] size-1.5 rounded-full"
            style={{ background: color }}
            initial={{ x: Math.cos(angle) * radius * 0.55, y: Math.sin(angle) * radius * 0.55, opacity: 1, scale: 1 }}
            animate={{ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, opacity: 0, scale: 0.3 }}
            transition={{ duration: 0.7, ease: 'easeOut' }}
          />
        )
      })}
      <motion.span
        className="absolute -top-3 left-1/2 -ml-2.5 grid size-5 place-items-center rounded-full bg-ok text-bg"
        initial={{ y: 6, scale: 0, opacity: 1 }}
        animate={{ y: -22, scale: 1, opacity: [1, 1, 0] }}
        transition={{ duration: 0.95, ease: 'easeOut', scale: { type: 'spring', bounce: 0.6, duration: 0.45 } }}
      >
        <Check size={12} strokeWidth={3.5} />
      </motion.span>
    </span>
  )
}
