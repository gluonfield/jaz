import { Lock, UserPlus, Users } from 'lucide-react'
import type { ProjectVisibility } from '@/lib/api/projects'

// The one vocabulary for who can reach a shared thing.
export const ACCESS = {
  private: { label: 'Private', Icon: Lock },
  selected: { label: 'Specific people', Icon: UserPlus },
  team: { label: 'Everyone', Icon: Users },
} satisfies Record<ProjectVisibility, { label: string; Icon: typeof Lock }>
