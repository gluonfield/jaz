import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AddGitHubRepository, RepositoryRows } from '@/components/cloud/GitHubRepoPicker'
import { AdvancedSection, HTTPSecretsSection, VariablesSection } from '@/components/environments/EnvironmentAccess'
import { Card, Row, Section, TextArea } from '@/components/environments/EnvironmentParts'
import { InternetAccessSection, ScriptsSection } from '@/components/environments/EnvironmentSetupSections'
import { EnvironmentStatusLine } from '@/components/environments/EnvironmentStatusLine'
import { useEnvironmentDraft } from '@/components/environments/useEnvironmentDraft'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { SkeletonRows } from '@/components/ui/Skeleton'
import {
  environmentQuery,
  publishEnvironment,
  testEnvironment,
  type CloudEnvironmentDetail,
  type EnvironmentVisibility,
} from '@/lib/api/cloudEnvironments'
import { environmentStatus, publishedAsDrafted } from '@/lib/cloudEnvironments'
import { useCloudCatalogScope } from '@/lib/cloudSession'

const VISIBILITY = [
  { value: 'only_me', label: 'Only me', description: 'For your private threads and projects.' },
  { value: 'org', label: 'Workspace', description: 'Anyone in the workspace can start threads in it.' },
]

const preparing = (detail?: CloudEnvironmentDetail) =>
  detail?.publish?.status === 'preparing' || detail?.test?.status === 'running'

// `agentWorking` keeps the form following the setup agent's edits to the draft.
export function EnvironmentEditor({ environmentId, agentWorking }: { environmentId: string; agentWorking: boolean }) {
  const { workspaceID } = useCloudCatalogScope()
  const environment = useQuery({
    ...environmentQuery(environmentId),
    refetchInterval: (query) => (agentWorking || preparing(query.state.data) ? 2_000 : false),
  })
  if (environment.isPending) return <div className="p-5"><SkeletonRows count={6} /></div>
  if (environment.isError) return <p className="p-5 text-[13px] text-danger">{environment.error.message}</p>
  return <EnvironmentForm key={environmentId} workspaceID={workspaceID} detail={environment.data} />
}

function EnvironmentForm({ workspaceID, detail }: { workspaceID: string; detail: CloudEnvironmentDetail }) {
  const navigate = useNavigate()
  const { form, set, unsaved, pending, save, prepare } = useEnvironmentDraft(workspaceID, detail)
  const busy = pending || preparing(detail)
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
            <Card className="space-y-2 px-3 py-2">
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
        <Section title="Privacy">
          <Card>
            <Row label="Who can use">
              <Select
                aria-label="Who can use"
                value={form.visibility}
                options={VISIBILITY}
                onChange={(visibility) => set({ visibility: visibility as EnvironmentVisibility })}
              />
            </Row>
          </Card>
        </Section>
        <AdvancedSection
          workspaceID={workspaceID}
          detail={detail}
          connectionIds={form.oidc_connection_ids}
          onChange={(oidc_connection_ids) => set({ oidc_connection_ids })}
        />
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-3">
        <EnvironmentStatusLine status={environmentStatus(detail, unsaved)} className="flex-1 text-[12.5px] text-ink-3" />
        <Button disabled={busy} onClick={() => prepare(testEnvironment)}>Test in sandbox</Button>
        <Button disabled={!unsaved || pending} onClick={save}>Save draft</Button>
        {!unsaved && publishedAsDrafted(detail) ? (
          <Button variant="primary" onClick={() => void navigate({ to: '/new', search: { environment: detail.id } })}>
            Start new thread
          </Button>
        ) : (
          <Button variant="primary" disabled={busy || !form.name.trim()} onClick={() => prepare(publishEnvironment)}>
            Publish
          </Button>
        )}
      </footer>
    </div>
  )
}
