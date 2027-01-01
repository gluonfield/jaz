import { Checkbox } from '@/components/ui/Checkbox'
import { Switch } from '@/components/ui/Switch'
import { useIsCloudOnly } from '@/lib/cloudSession'
import { setExperimentalFeatures, useExperimentalFeatures } from '@/lib/experimentalFeatures'
import { telemetry } from '@/lib/telemetry'
import { useTelemetryPreference } from '@/lib/telemetry/useTelemetryPreference'
import { SettingsCard, SettingsHeader, SettingsRow } from '@/components/settings/SettingsCard'

export function GeneralSettings() {
  const experimental = useExperimentalFeatures()
  const cloudOnly = useIsCloudOnly()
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
        {cloudOnly ? null : (
          <SettingsRow title="Experimental features" description="Show the Jaz agent in the local model picker.">
            <Checkbox checked={experimental} onChange={setExperimentalFeatures} aria-label="Experimental features" />
          </SettingsRow>
        )}
      </SettingsCard>
    </section>
  )
}
