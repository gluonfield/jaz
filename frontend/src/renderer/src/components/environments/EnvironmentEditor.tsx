import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { useEffect, useEffectEvent } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { AddGitHubRepository, RepositoryRows } from '@/components/cloud/GitHubRepoPicker'
import { AdvancedSection, HTTPSecretsSection, VariablesSection } from '@/components/environments/EnvironmentAccess'
import { Card, Section, TextArea } from '@/components/environments/EnvironmentParts'
import { InternetAccessSection, ScriptsSection } from '@/components/environments/EnvironmentSetupSections'
import { EnvironmentStatusLine } from '@/components/environments/EnvironmentStatusLine'
import { useEnvironmentDraft } from '@/components/environments/useEnvironmentDraft'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { SkeletonRows } from '@/components/ui/Skeleton'
import {
  environmentQuery,
  environmentsQuery,
  syncPublishedEnvironment,
  type CloudEnvironmentDetail,
  type EnvironmentVisibility,
} from '@/lib/api/cloudEnvironments'
import { confirmedPublish, environmentStatus, snapshotWarming } from '@/lib/cloudEnvironments'
import { useCloudCatalogScope } from '@/lib/cloudSession'

const VISIBILITY = [
  { value: 'only_me', label: ACCESS.private.label, description: 'Only you, in your private threads and projects' },
  { value: 'org', label: ACCESS.team.label, description: 'All members of this workspace' },
]

const ACTION_STATUS = { save: 'Saving draft…', test: 'Starting sandbox test…', publish: 'Publishing…' }
const ACTION_ERROR = { save: 'Could not save the draft.', test: 'Could not start the sandbox test.', publish: 'Could not publish.' }

// `agentWorking` keeps the form following the setup agent's edits to the draft.
export function EnvironmentEditor({ environmentId, agentWorking }: { environmentId: string; agentWorking: boolean }) {
  const { account, workspaceID } = useCloudCatalogScope()
  const queryClient = useQueryClient()
  const environment = useQuery({
    ...environmentQuery(environmentId),
    refetchInterval: ({ state: { data } }) =>
      agentWorking || data?.publish?.status === 'preparing' || snapshotWarming(data?.publish) || data?.test?.status === 'running' ? 2_000 : false,
  })
  const version = environment.data?.published_version
  const publish = environment.data?.publish
  const reportedVersion = publish?.status === 'published' ? publish.version : undefined
  const { refetch } = environment
  const syncCatalog = useEffectEvent(() => {
    if (environment.data) syncPublishedEnvironment(queryClient, environment.data)
  })
  useEffect(() => {
    // The detail response can see a completed job after it reads the environment's published version.
    if (reportedVersion !== undefined && reportedVersion !== version) void refetch()
    else syncCatalog()
  }, [account, environmentId, refetch, reportedVersion, version])

  if (!environment.data) {
    return environment.isError
      ? <p role="alert" className="p-5 text-[13px] text-danger">{environment.error.message}</p>
      : <div className="p-5"><SkeletonRows count={6} /></div>
  }
  return (
    <EnvironmentForm
      key={`${account}:${environmentId}`}
      workspaceID={workspaceID}
      detail={environment.data}
      refreshError={environment.error}
    />
  )
}

function EnvironmentForm({ workspaceID, detail, refreshError }: {
  workspaceID: string
  detail: CloudEnvironmentDetail
  refreshError: Error | null
}) {
  const navigate = useNavigate()
  const catalog = useQuery({ ...environmentsQuery, enabled: false })
  const { form, set, unsaved, action } = useEnvironmentDraft(workspaceID, detail)
  const publishing = detail.publish?.status === 'preparing'
  const requestingPublish = action.isPending && action.variables === 'publish'
  const publication = confirmedPublish(detail)
  const canUse = !detail.disabled && !unsaved && publication?.revision === detail.revision
  const availableInCatalog = publication && catalog.data?.some((environment) =>
    environment.id === detail.id && !environment.disabled && (environment.published_version ?? 0) >= publication.version,
  )
  const snapshotFailed = publication?.snapshot_status === 'failed'
  const busy = action.isPending || !detail.can_edit
  let status = environmentStatus(detail, unsaved)
  if (action.isPending) status = { tone: 'working', label: snapshotFailed && requestingPublish ? 'Retrying snapshot…' : ACTION_STATUS[action.variables] }
  else if (!publishing && !unsaved && action.isSuccess && action.variables === 'save' && !canUse) status = { tone: 'ok', label: 'Draft saved' }
  let error: string | undefined
  if (action.isError) {
    const prefix = action.variables === 'publish' && snapshotFailed && canUse ? 'Could not retry the snapshot.' : ACTION_ERROR[action.variables]
    error = `${prefix} ${action.error.message}`
  }
  else if (detail.publish?.status === 'failed' && !requestingPublish) error = detail.publish.error || 'Sandbox preparation failed.'
  else if (snapshotFailed && !requestingPublish) error = publication.snapshot_error || 'Snapshot preparation failed.'
  else if (refreshError) error = `Could not refresh environment status. ${refreshError.message}`
  else if (canUse && catalog.error) error = `Could not refresh the environments list. ${catalog.error.message}`
  const allowDomain = (domain: string) => set({
    egress: { ...form.egress, additional_allowed_domains: [...new Set([...form.egress.additional_allowed_domains, domain])] },
  })

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">
        <input
          aria-label="Environment name"
          value={form.name}
          placeholder="Environment name"
          onChange={(event) => set({ name: event.target.value })}
          className="-mx-1.5 block w-full rounded-control bg-transparent px-1.5 py-1 text-[16px] font-medium text-ink outline-none transition duration-150 placeholder:text-ink-3 hover:bg-ink/[0.04] focus:bg-ink/[0.04]"
        />
        <Section title="Description">
          <TextArea
            aria-label="Description"
            rows={2}
            value={form.description}
            placeholder="Describe when to use this environment"
            onChange={(event) => set({ description: event.target.value })}
          />
        </Section>
        <Section
          title="Repositories"
          info="Cloned into every thread that starts in this environment, before the install script runs."
          action={
            <AddGitHubRepository
              value={form.repos}
              includePersonal={form.visibility === 'only_me'}
              onSelect={(repo) => set({ repos: [...form.repos, repo] })}
            />
          }
        >
          {form.repos.length ? (
            <Card>
              <RepositoryRows value={form.repos} onChange={(repos) => set({ repos })} />
            </Card>
          ) : null}
        </Section>
        <ScriptsSection draft={form} test={detail.test} onChange={set} onAllowDomain={allowDomain} />
        <InternetAccessSection
          egress={form.egress}
          ceiling={detail.egress_ceiling}
          packageDomains={detail.package_manager_domains}
          onChange={(egress) => set({ egress })}
        />
        <HTTPSecretsSection
          workspaceID={workspaceID}
          detail={detail}
          secrets={form.http_secrets}
          onChange={(http_secrets) => set({ http_secrets })}
        />
        <VariablesSection variables={form.env_vars} onChange={(env_vars) => set({ env_vars })} />
        <Section
          title="Who can use it"
          action={
            <Select
              aria-label="Who can use it"
              value={form.visibility}
              options={VISIBILITY}
              onChange={(visibility) => set({ visibility: visibility as EnvironmentVisibility })}
            />
          }
        />
        <AdvancedSection
          workspaceID={workspaceID}
          detail={detail}
          connectionIds={form.oidc_connection_ids}
          onChange={(oidc_connection_ids) => set({ oidc_connection_ids })}
        />
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-5 py-3">
        {error && (
          <div className="flex w-full flex-wrap items-center gap-x-2">
            <p role="alert" className="min-w-0 flex-1 wrap-anywhere text-[12.5px] text-danger">{error}</p>
            {snapshotFailed && canUse && (
              <Button size="sm" disabled={busy} onClick={() => action.mutate('publish')}>Retry snapshot</Button>
            )}
          </div>
        )}
        <div role="status" className="min-w-0 flex-1 basis-32 text-[12.5px] text-ink-2">
          <EnvironmentStatusLine status={status} className="max-w-full" />
          {(publishing || (requestingPublish && !canUse && !unsaved)) && (
            <p className="mt-0.5">
              {unsaved ? 'Unsaved changes.' : 'Draft saved.'}
              {publishing && ' Available in new chats when ready.'}
            </p>
          )}
          {snapshotWarming(publication) && <p className="mt-0.5">Warming the snapshot for your first turn.</p>}
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-1">
          <Button disabled={busy || publishing || detail.test?.status === 'running'} onClick={() => action.mutate('test')}>
            Test in sandbox
          </Button>
          <Button disabled={!unsaved || busy} onClick={() => action.mutate('save')}>Save draft</Button>
          {canUse ? (
            <Button
              variant="primary"
              disabled={busy || !availableInCatalog}
              onClick={() => void navigate({ to: '/new', search: { environment: detail.id } })}
            >
              Use in new chat
              <ArrowRight size={14} aria-hidden />
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || publishing || !form.name.trim()} onClick={() => action.mutate('publish')}>
              Publish
            </Button>
          )}
        </div>
      </footer>
    </div>
  )
}
