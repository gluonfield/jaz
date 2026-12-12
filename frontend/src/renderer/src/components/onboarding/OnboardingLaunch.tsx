import { createRoot } from 'react-dom/client'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { type Passage, crossLine, wait } from '@/components/launch/passage'
import type { BotAvatar as Avatar } from '@/lib/api/types'
import { BOT_COLORS } from '@/lib/bots'

// The bot is not woken before it has been seen asleep on the line.
const ASLEEP_MS = 1400
// Its cheer is watched this long before the line opens.
const CHEER_MS = 800

// The bot stays live above the particles so it can wake once setup succeeds.
export function wakeBot(avatar: Avatar, name: string): Passage | undefined {
  const stand = document.createElement('span')
  stand.className = 'mr-5 inline-block size-[72px]'
  const face = createRoot(stand)
  // The face cheers when its `completion` changes, as it does on waking.
  const show = (mood: 'away' | 'idle') => face.render(<BotAvatar avatar={avatar} size={72} live mood={mood} completion={mood} />)
  const passage = crossLine({
    kind: 'bot',
    name,
    tone: BOT_COLORS[avatar.color],
    mount: (rising) => {
      rising.append(stand, name)
      show('away')
      return () => face.unmount()
    },
  })
  if (!passage) return
  const asleep = wait(ASLEEP_MS)
  return {
    ...passage,
    arrive: async () => {
      await asleep
      show('idle')
      await wait(CHEER_MS)
      return passage.arrive()
    },
  }
}
