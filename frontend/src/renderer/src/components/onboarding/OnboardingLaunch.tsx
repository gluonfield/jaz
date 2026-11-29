import { type Root, createRoot } from 'react-dom/client'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { type Passage, crossLine, lampTone, wait } from '@/components/launch/passage'
import type { BotAvatar as Avatar } from '@/lib/api/types'
import { getColorTheme, linkedHues } from '@/lib/appearanceScheme'
import { BOT_COLORS } from '@/lib/bots'

// The bot is not woken before it has been seen asleep on the line.
const ASLEEP_MS = 1400
// Its cheer is watched this long before the line opens.
const CHEER_MS = 800

// Setup's last passage, on the launch stage: the window closes onto the line
// of light, which burns at its middle in the bot's colour and to either side
// in the look that was picked. The bot rises from behind the line beside its
// name, asleep. Once the app is ready behind the line it wakes and cheers,
// and the line bursts open onto the app.
export function wakeBot(avatar: Avatar, name: string): Passage {
  const hues = linkedHues(getColorTheme())
  let face: Root | undefined
  // The face cheers when its `completion` changes, as it does on waking.
  const show = (mood: 'away' | 'idle') => face?.render(<BotAvatar avatar={avatar} size={72} live mood={mood} completion={mood} />)
  const passage = crossLine({
    label: `Waking ${name}`,
    tones: [lampTone(hues[0] ?? 0), BOT_COLORS[avatar.color], lampTone(hues.at(-1) ?? 0)],
    from: 1,
    to: 1,
    word: (rising) => {
      const stand = document.createElement('span')
      stand.className = 'mr-5 inline-block size-[72px]'
      rising.append(stand, name)
      const root = createRoot(stand)
      face = root
      show('away')
      return () => root.unmount()
    },
  })
  const asleep = wait(ASLEEP_MS)
  return {
    ...passage,
    arrive: async () => {
      // Where the passage is not played, there is no bot to wake.
      if (face) {
        await asleep
        show('idle')
        await wait(CHEER_MS)
      }
      return passage.arrive()
    },
  }
}
