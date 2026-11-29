import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { EnvironmentStatusLine } from '@/components/environments/EnvironmentStatusLine'
import { useEnvironmentSetup } from '@/components/environments/useEnvironmentSetup'
import { SettingsCard } from '@/components/settings/SettingsCard'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Modal } from '@/components/ui/Modal'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { archiveEnvironment, environmentsQuery, type CloudEnvironment } from '@/lib/api/cloudEnvironments'
import { environmentStatus } from '@/lib/cloudEnvironments'
import { useCloudCatalogScope } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

function summary(environment: CloudEnvironment): string {
  return [
    environment.visibility === 'org' ? 'Workspace' : 'Only me',
    environment.can_edit ? '' : environment.owner_name ?? '',
    ...environment.repos.map(({ repo }) => repo),
  ].filter(Boolean).join(' · ')
}

export function EnvironmentsModal({ onClose }: { onClose: () => void }) {
  const environments = useQuery(environmentsQuery)
  const setup = useEnvironmentSetup()
  const { workspaceID } = useCloudCatalogScope()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [confirming, setConfirming] = useState('')
  const archive = useMutation({
    mutationFn: (id: string) => archiveEnvironment(workspaceID, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.cloudEnvironments }),
    onError: (error) => toast(`Couldn't archive the environment: ${error.message}`, 'danger'),
  })

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Environments"
      description="Reusable setups for Cloud threads: repositories, installed dependencies and network access."
      footer={
        <>
          <span />
          <Button variant="primary" disabled={setup.isPending} onClick={() => setup.mutate(undefined)}>
            <Plus size={14} />
            Create environment
          </Button>
        </>
      }
    >
      {environments.isPending ? (
        <SkeletonRows />
      ) : environments.isError ? (
        <p className="text-[13px] text-danger">{environments.error.message}</p>
      ) : environments.data.length === 0 ? (
        <p className="text-[13px] text-ink-2">Cloud threads start in the Default environment until you create one.</p>
      ) : (
        <SettingsCard className="overflow-hidden">
          {environments.data.map((environment) => (
            <div key={environment.id} className="flex min-h-[52px] items-center gap-3 border-t border-border px-3 py-2 first:border-t-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-ink">{environment.name}</p>
                <p className="mt-0.5 flex min-w-0 items-center gap-2 text-[12px] text-ink-3">
                  <EnvironmentStatusLine status={environmentStatus(environment)} className="shrink-0" />
                  <span className="truncate">{summary(environment)}</span>
                </p>
              </div>
              {!environment.can_edit ? null : confirming === environment.id ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming('')}>Cancel</Button>
                  <Button size="sm" variant="danger" disabled={archive.isPending} onClick={() => archive.mutate(environment.id)}>Archive</Button>
                </>
              ) : (
                <>
                  <Button size="sm" disabled={setup.isPending} onClick={() => setup.mutate(environment.id)}>Edit</Button>
                  <IconButton size="sm" variant="danger" aria-label={`Archive ${environment.name}`} title="Archive" onClick={() => setConfirming(environment.id)}>
                    <Trash2 size={14} />
                  </IconButton>
                </>
              )}
            </div>
          ))}
        </SettingsCard>
      )}
    </Modal>
  )
}
