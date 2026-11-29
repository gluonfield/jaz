import { ThemePresets } from '@/components/settings/ColorThemeSettings'
import { SettingsCard, SettingsRow } from '@/components/settings/SettingsCard'
import { ThemeModePicker } from '@/components/settings/ThemeModePicker'
import { Switch } from '@/components/ui/Switch'
import { hasSystemPermissions } from '@/lib/systemPermissions'

const ALL_STEPS = ['appearance', 'agents', 'connections', 'permissions', 'bots'] as const

export type SetupStep = (typeof ALL_STEPS)[number]

// The setup steps in order; the last one finishes setup.
export const STEPS = ALL_STEPS.filter((step) => hasSystemPermissions || step !== 'permissions')

// Each subtitle fits one line of the card, so the header is the same height
// on every step.
export const STEP_COPY: Record<SetupStep, { title: string; subtitle: string }> = {
  appearance: { title: 'Make it yours', subtitle: 'Pick a look, and whether Jaz remembers you.' },
  agents: { title: 'Connect your agents', subtitle: 'Jaz runs on the coding agents you already use.' },
  connections: { title: 'Connect your world', subtitle: 'Your email and chats become context for your agents.' },
  permissions: { title: 'Allow access', subtitle: 'Let Jaz use your apps, hear you and notify you.' },
  bots: { title: 'Meet your bots', subtitle: "Each has a job and keeps working while you're away." },
}

export function Personalize({ memory, onMemoryChange }: { memory: boolean; onMemoryChange: (enabled: boolean) => void }) {
  return (
    <>
      <ThemeModePicker />
      <SettingsCard className="mt-3 p-3">
        <ThemePresets />
      </SettingsCard>
      <SettingsCard className="mt-3">
        <SettingsRow title="Memory" description="Jaz remembers your preferences and projects.">
          <Switch checked={memory} onChange={onMemoryChange} aria-label="Enable memory" />
        </SettingsRow>
      </SettingsCard>
    </>
  )
}
