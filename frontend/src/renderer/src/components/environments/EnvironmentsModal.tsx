import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { EnvironmentUserSecretsDialog } from '@/components/environments/EnvironmentUserSecrets'
import { EnvironmentStatusLine } from '@/components/environments/EnvironmentStatusLine'
import { useEnvironmentSetup } from '@/components/environments/useEnvironmentSetup'
import { SettingsCard } from '@/components/settings/SettingsCard'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Modal } from '@/components/ui/Modal'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { archiveEnvironment, environmentsQuery, type CloudEnvironment } from '@/lib/api/cloudEnvironments'
import { environmentStatus, environmentSummary } from '@/lib/cloudEnvironments'
import { useCloudCatalogScope } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

// Who else it is for, then what it brings. An environment of your own says nothing about sharing.
function summary(environment: CloudEnvironment): string {
  return [
    environment.can_edit ? '' : environment.owner_name ?? '',
    environment.visibility === 'org' ? ACCESS.team.label : environment.visibility === 'space' ? 'Project' : '',
    environmentSummary(environment),
  ].filter(Boolean).join(' · ')
}

export function EnvironmentsModal({ onClose }: { onClose: () => void }) {
  const environments = useQuery(environmentsQuery)
  const setup = useEnvironmentSetup()
  const { workspaceID } = useCloudCatalogScope()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [confirming, setConfirming] = useState('')
  const [secretEnvironment, setSecretEnvironment] = useState<CloudEnvironment>()
  const archive = useMutation({
    mutationFn: (id: string) => archiveEnvironment(workspaceID, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.cloudEnvironments }),
    onError: (error) => toast(`Couldn't archive the environment: ${error.message}`, 'danger'),
  })

  if (secretEnvironment) return (
    <EnvironmentUserSecretsDialog workspaceID={workspaceID} id={secretEnvironment.id} slots={secretEnvironment.required_user_secrets ?? []} onClose={() => setSecretEnvironment(undefined)} />
  )
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Environments"
      description="What a Cloud thread starts with: its repositories, installed tools and network access."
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
      ) : environments.isError && !environments.data ? (
        <p className="text-[13px] text-danger">{environments.error.message}</p>
      ) : environments.data.length === 0 ? (
        <p className="text-[13px] text-ink-2">Cloud threads start in the Default environment until you create one.</p>
      ) : (
        <SettingsCard className="overflow-hidden">
          {environments.data.map((environment) => {
            const status = environmentStatus(environment)
            const detail = summary(environment)
            return (
              <div key={environment.id} className="group/row flex min-h-[52px] items-center gap-1 border-t border-border pr-2 transition-colors duration-150 first:border-t-0 has-[button:enabled:hover]:bg-ink/[0.03]">
                <button
                  type="button"
                  disabled={!environment.can_edit || setup.isPending}
                  onClick={() => setup.mutate(environment.id)}
                  className="min-w-0 flex-1 cursor-pointer self-stretch px-3 py-2 text-left disabled:cursor-default"
                >
                  <span className="block truncate text-[13px] font-medium text-ink">{environment.name}</span>
                  {status.tone !== 'ok' || detail ? (
                    <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[12px] text-ink-3">
                      {status.tone === 'ok' ? null : <EnvironmentStatusLine status={status} className="shrink-0" />}
                      <span className="truncate">{detail}</span>
                    </span>
                  ) : null}
                </button>
                {environment.required_user_secrets?.length ? (
                  <Button size="sm" onClick={() => setSecretEnvironment(environment)}>Personal secrets</Button>
                ) : null}
                {!environment.can_edit ? null : confirming === environment.id ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setConfirming('')}>Cancel</Button>
                    <Button size="sm" variant="danger" disabled={archive.isPending} onClick={() => archive.mutate(environment.id)}>Archive</Button>
                  </>
                ) : (
                  <IconButton
                    size="sm"
                    variant="danger"
                    aria-label={`Archive ${environment.name}`}
                    title="Archive"
                    onClick={() => setConfirming(environment.id)}
                    className="opacity-0 transition-opacity duration-150 focus-visible:opacity-100 group-hover/row:opacity-100 max-sm:opacity-100"
                  >
                    <Trash2 size={14} />
                  </IconButton>
                )}
              </div>
            )
          })}
        </SettingsCard>
      )}
    </Modal>
  )
}
