import { useMutation, useQuery } from '@tanstack/react-query'
import { Select, type SelectOption } from '@/components/ui/Select'
import { Checkbox } from '@/components/ui/Checkbox'
import { Switch } from '@/components/ui/Switch'
import { responseSettings, type Verbosity } from '@/lib/api/settings'
import { useCloudCatalogScope, useIsCloudOnly, useIsCloudViewer } from '@/lib/cloudSession'
import { LOCAL_WORKSPACE_ID } from '@/lib/cloudWorkspaceDisplay'
import { setExperimentalFeatures, useExperimentalFeatures } from '@/lib/experimentalFeatures'
import { telemetry } from '@/lib/telemetry'
import { useTelemetryPreference } from '@/lib/telemetry/useTelemetryPreference'
import { SettingsCard, SettingsHeader, SettingsRow } from '@/components/settings/SettingsCard'

const verbosityOptions = [
  { value: 'concise', label: 'Concise', description: 'Just the essentials' },
  { value: 'balanced', label: 'Balanced', description: 'Key points with context' },
  { value: 'detailed', label: 'Detailed', description: 'Fuller explanations and examples' },
] satisfies SelectOption<Verbosity>[]

function ResponseVerbosity({ account, workspaceID }: { account: string; workspaceID: string }) {
  const viewer = useIsCloudViewer()
  const settings = responseSettings(account, workspaceID)
  const { data, isError, refetch } = useQuery(settings.query)
  const save = useMutation(settings.save)
  const selected = save.isPending ? save.variables : data?.response_verbosity

  return (
    <SettingsRow title="Response verbosity" description="Applies to replies and Markdown documents in new threads.">
      {isError && !data ? (
        <button type="button" className="text-[13px] text-ink-2 hover:text-ink" onClick={() => void refetch()}>
          Retry loading
        </button>
      ) : (
        <>
          {save.isError ? <span role="alert" className="mr-2 text-xs text-danger">Couldn’t save</span> : null}
          <Select
            aria-label="Response verbosity"
            variant="plain"
            className="min-h-10"
            value={selected ?? ''}
            fallbackLabel="Loading…"
            options={verbosityOptions}
            disabled={viewer || !data}
            onChange={(value) => {
              if (value !== selected) save.mutate(value)
            }}
          />
        </>
      )}
    </SettingsRow>
  )
}

export function GeneralSettings() {
  const experimental = useExperimentalFeatures()
  const cloudOnly = useIsCloudOnly()
  const { account, workspaceID } = useCloudCatalogScope()
  const telemetryEnabled = useTelemetryPreference() === true

  return (
    <section>
      <SettingsHeader title="General" />
      <SettingsCard className="mt-4">
        <ResponseVerbosity
          key={account}
          account={account}
          workspaceID={cloudOnly ? '' : workspaceID || LOCAL_WORKSPACE_ID}
        />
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
