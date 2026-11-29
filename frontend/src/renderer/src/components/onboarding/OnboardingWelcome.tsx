import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { HorizonBelow } from '@/components/launch/Horizon'
import { Button } from '@/components/ui/Button'
import type { BotAvatar as Avatar } from '@/lib/api/types'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { HORIZON } from '@/lib/frameLight'

// Who stands on the line, and how far from the window's centre.
const CAST: { avatar: Avatar; at: number; size: number }[] = [
  { avatar: { shape: 'squircle', color: 'orange' }, at: -214, size: 40 },
  { avatar: { shape: 'blob', color: 'teal' }, at: -144, size: 54 },
  { avatar: { shape: 'pill', color: 'purple' }, at: 140, size: 50 },
  { avatar: { shape: 'hex', color: 'pink' }, at: 210, size: 42 },
]

// The first thing a new user sees: the launch stage held on its line of
// light, where a few bots climb up beside the name and watch the cursor,
// taking turns to cheer. Starting lets the line go, and it opens onto setup.
export function OnboardingWelcome({ onStart }: { onStart: () => void }) {
  const reduced = useReducedEffectsMotion()
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setTurn((value) => value + 1), 2200)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <>
      <div
        aria-hidden
        className="night pointer-events-none fixed inset-x-0 h-[72px] overflow-hidden"
        style={{ top: `calc(${HORIZON * 100}% - 73px)` }}
      >
        {CAST.map(({ avatar, at, size }, index) => (
          <motion.div
            key={avatar.shape}
            className="absolute bottom-0"
            style={{ left: `calc(50% + ${at - size / 2}px)` }}
            initial={reduced ? false : { y: '115%' }}
            animate={{ y: 0 }}
            transition={{ type: 'spring', bounce: 0.45, duration: 0.8, delay: 1.1 + index * 0.16 }}
          >
            <BotAvatar avatar={avatar} size={size} live completion={String(Math.ceil((turn - index) / CAST.length))} />
          </motion.div>
        ))}
      </div>
      <HorizonBelow>
        <h1 className="text-[15px] text-ink-2">A personal AI on machines you own</h1>
        <Button variant="primary" size="lg" autoFocus className="mt-7 px-6" onClick={onStart}>
          Get Started
        </Button>
      </HorizonBelow>
    </>
  )
}
