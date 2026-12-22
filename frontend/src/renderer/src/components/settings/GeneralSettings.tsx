import { Switch } from '@/components/ui/Switch'
import { useTelemetryEnabled } from '@/lib/telemetry/useTelemetryEnabled'
import { SettingsCard, SettingsHeader, SettingsRow } from '@/components/settings/SettingsCard'

export function GeneralSettings() {
  const [telemetryEnabled, setTelemetryEnabled] = useTelemetryEnabled()

  return (
    <section>
      <SettingsHeader title="General" />
      <SettingsCard className="mt-4">
        <SettingsRow
          title="Share telemetry"
          description="Sends coarse action metadata only. No prompts, transcripts, paths, file names, recordings, or page tracking."
        >
          <Switch checked={telemetryEnabled} onChange={setTelemetryEnabled} aria-label="Share telemetry" />
        </SettingsRow>
      </SettingsCard>
    </section>
  )
}
