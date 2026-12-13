import { hasSystemPermissions } from '@/lib/systemPermissions'

const ALL_STEPS = ['appearance', 'agents', 'connections', 'permissions', 'bots', 'scenery'] as const

export type SetupStep = (typeof ALL_STEPS)[number]

// The setup steps in order; the last one finishes setup.
export const STEPS = ALL_STEPS.filter((step) => hasSystemPermissions || step !== 'permissions')

export const STEP_TITLES: Record<SetupStep, string> = {
  appearance: 'Make it yours',
  agents: 'Connect your agents',
  connections: 'Connect your world',
  permissions: 'Allow access',
  bots: 'Name your bot',
  scenery: 'Choose your scenery',
}
