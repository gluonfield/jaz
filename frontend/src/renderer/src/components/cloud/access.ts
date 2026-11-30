import { Lock, UserPlus, Users } from 'lucide-react'
import type { SpaceVisibility } from '@/lib/api/cloudSpaces'

// The one vocabulary for who can reach a shared thing.
export const ACCESS = {
  private: { label: 'Private', Icon: Lock },
  selected: { label: 'Specific people', Icon: UserPlus },
  team: { label: 'Everyone', Icon: Users },
} satisfies Record<SpaceVisibility, { label: string; Icon: typeof Lock }>
