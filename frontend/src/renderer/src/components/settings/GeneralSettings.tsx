import { Switch } from '@/components/ui/Switch'
import { useTelemetryEnabled } from '@/lib/telemetry/useTelemetryEnabled'
import { SettingsCard, SettingsHeader, SettingsRow } from '@/components/settings/SettingsCard'
import { useExperimentalFeaturesEnabled } from './sections'

export function GeneralSettings() {
  const [telemetryEnabled, setTelemetryEnabled] = useTelemetryEnabled()
  const [experimentalEnabled, setExperimentalEnabled] = useExperimentalFeaturesEnabled()

  return (
    <section>
      <SettingsHeader title="General" />
      <SettingsCard className="mt-4">
        <SettingsRow
          title="Enable experimental features"
          description="Shows experimental sections in release builds. Development builds always show them."
        >
          <Switch
            checked={experimentalEnabled}
            onChange={setExperimentalEnabled}
            aria-label="Enable experimental features"
          />
        </SettingsRow>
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
