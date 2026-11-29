import { Check } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { Input } from '@/components/ui/Input'
import type { Bot } from '@/lib/api/types'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'

const TASKS = [
  { doing: 'Booking lunch with Lena', done: 'Lunch booked, Thursday 12:30' },
  { doing: 'Planning your week', done: 'Mornings kept free' },
  { doing: 'Preparing your 1:1 notes', done: '1:1 notes ready' },
]

// The bot's work loops on a 400 ms tick: two of typing, twelve of work, five
// of result.
const TICK = 400
const TYPING = 2
const WORKED = TYPING + 12
const CYCLE = WORKED + 5

// The bot every install starts with, named here: its face follows the cursor
// and cheers each task it finishes beside the name. A name left alone or
// emptied keeps the one the bot has.
export function BotName({
  bot,
  name,
  onNameChange,
}: {
  bot?: Pick<Bot, 'name' | 'avatar'>
  name?: string
  onNameChange: (name: string) => void
}) {
  const current = bot?.name ?? 'Prime'
  const reduced = useReducedEffectsMotion()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), TICK)
    return () => window.clearInterval(timer)
  }, [])
  const turn = Math.floor(tick / CYCLE)
  const phase = tick % CYCLE
  const task = TASKS[turn % TASKS.length]
  const done = phase >= WORKED
  return (
    <div className="flex items-center gap-3">
      <motion.div
        initial={reduced ? false : { scale: 0.3, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', bounce: 0.5, duration: 0.7 }}
      >
        <BotAvatar avatar={bot?.avatar ?? { shape: 'blob', color: 'teal' }} size={42} live completion={String(turn + Number(done))} />
      </motion.div>
      <div className="w-[200px] shrink-0">
        <Input
          value={name ?? current}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={current}
          maxLength={20}
          autoComplete="off"
          spellCheck={false}
          aria-label="Bot name"
          className="font-medium"
        />
      </div>
      <p className="ml-auto min-w-0 truncate text-[12px] leading-[18px] text-ink">
        {phase < TYPING ? (
          <TypingDots />
        ) : done ? (
          <span className="flex items-center gap-1.5 text-ink-2">
            <motion.span
              className="flex size-4 items-center justify-center rounded-full bg-ok text-bg"
              initial={reduced ? false : { scale: 0, rotate: -90 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ type: 'spring', bounce: 0.6, duration: 0.5 }}
            >
              <Check size={10} strokeWidth={3.5} />
            </motion.span>
            <Streamed key={`done-${turn}`} text={task.done} reduced={reduced} />
          </span>
        ) : (
          <Streamed key={`doing-${turn}`} text={task.doing} done={`${task.doing}…`} reduced={reduced} />
        )}
      </p>
    </div>
  )
}

// Words arrive one at a time, like a reply streaming in. Once complete, the
// line can carry its finished form (a working line gains its shimmer).
function Streamed({ text, done, reduced }: { text: string; done?: string; reduced: boolean }) {
  const words = text.split(' ')
  const [shown, setShown] = useState(reduced ? words.length : 0)
  useEffect(() => {
    if (shown >= words.length) {
      return
    }
    const timer = window.setTimeout(() => setShown(shown + 1), 70)
    return () => window.clearTimeout(timer)
  }, [shown, words.length])
  if (shown >= words.length) {
    return <span className={done ? 'live-shimmer' : undefined}>{done ?? text}</span>
  }
  return (
    <span className={done ? 'text-ink-3' : undefined}>
      {words.slice(0, shown).map((word, index) => (
        <motion.span key={index} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}>
          {index ? ` ${word}` : word}
        </motion.span>
      ))}
    </span>
  )
}

function TypingDots() {
  return (
    <span aria-label="Typing" className="flex h-[18px] items-center gap-1 px-0.5">
      {[0, 1, 2].map((index) => (
        <motion.span
          key={index}
          className="size-1.5 rounded-full bg-ink-3"
          animate={{ y: [0, -3, 0], opacity: [0.4, 1, 0.4] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: index * 0.15 }}
        />
      ))}
    </span>
  )
}
