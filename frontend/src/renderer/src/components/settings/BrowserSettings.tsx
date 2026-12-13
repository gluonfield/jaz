import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { SettingsHeader } from '@/components/settings/SettingsCard'
import { BrowserProfileImport } from '@/components/browser/BrowserProfileImport'
import { EmptyState } from '@/components/ui/EmptyState'
import { Skeleton } from '@/components/ui/Skeleton'
import { Switch } from '@/components/ui/Switch'
import { useToast } from '@/components/ui/toast'
import { browserSettingsQuery, updateBrowserSettings } from '@/lib/api/settings'
import { keys } from '@/lib/query/keys'

export function BrowserSettings() {
  const status = useQuery(browserSettingsQuery)
  const queryClient = useQueryClient()
  const toast = useToast()
  const toggle = useMutation({
    mutationFn: updateBrowserSettings,
    onSuccess: (next) => queryClient.setQueryData(keys.browserSettings, next),
    onError: (error: Error) => toast(`Couldn't update browser settings: ${error.message}`, 'danger'),
  })

  return (
    <section className="space-y-4">
      <SettingsHeader title="Browser" description="Agent browsing opens this conversation’s side browser.">
        {status.isSuccess && (
          <Switch
            className="before:absolute before:-inset-x-1 before:-inset-y-3"
            checked={status.data.enabled}
            disabled={toggle.isPending}
            onChange={(enabled) => toggle.mutate(enabled)}
            aria-label="Enable browser tools"
          />
        )}
      </SettingsHeader>
      {status.isPending && <Skeleton className="h-28" />}
      {status.isError && <EmptyState title="Couldn't load browser settings">{status.error.message}</EmptyState>}
      {status.isSuccess && <BrowserProfileImport />}
    </section>
  )
}
