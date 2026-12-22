import { Switch } from '@/components/ui/Switch'
import { telemetry } from '@/lib/telemetry'
import { useTelemetryPreference } from '@/lib/telemetry/useTelemetryPreference'
import { SettingsCard, SettingsHeader, SettingsRow } from '@/components/settings/SettingsCard'

export function GeneralSettings() {
  const telemetryEnabled = useTelemetryPreference() === true

  return (
    <section>
      <SettingsHeader title="General" />
      <SettingsCard className="mt-4">
        <SettingsRow
          title="Share telemetry"
          description="Sends coarse action metadata only. No prompts, transcripts, paths, file names, recordings, or page tracking."
        >
          <Switch checked={telemetryEnabled} onChange={telemetry.setEnabled} aria-label="Share telemetry" />
        </SettingsRow>
      </SettingsCard>
    </section>
  )
}
