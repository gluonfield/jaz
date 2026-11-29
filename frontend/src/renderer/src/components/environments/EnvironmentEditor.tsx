import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { AddGitHubRepository, RepositoryRows } from '@/components/cloud/GitHubRepoPicker'
import { AdvancedSection, HTTPSecretsSection, VariablesSection } from '@/components/environments/EnvironmentAccess'
import { Card, EditRow, Hint, Row, Section, TextArea } from '@/components/environments/EnvironmentParts'
import { EnvironmentStatusLine } from '@/components/environments/EnvironmentStatusLine'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { Switch } from '@/components/ui/Switch'
import { useToast } from '@/components/ui/toast'
import { ApiError } from '@/lib/api/client'
import {
  environmentQuery,
  publishEnvironment,
  saveEnvironmentDraft,
  testEnvironment,
  type CloudEnvironmentDetail,
  type EnvironmentDraft,
  type EnvironmentTest,
  type EnvironmentVisibility,
} from '@/lib/api/cloudEnvironments'
import { draftChanged, environmentStatus, mergeDraft, parseDomains } from '@/lib/cloudEnvironments'
import { useCloudCatalogScope } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

const VISIBILITY = [
  { value: 'only_me', label: 'Only me', description: 'For your private threads and projects.' },
  { value: 'org', label: 'Workspace', description: 'Anyone in the workspace can start threads in it.' },
]

const CEILING_NOTE = {
  no_internet: 'Your workspace blocks internet access for Cloud threads.',
  allowlist: 'Your workspace limits Cloud threads to allowed domains.',
  full: '',
}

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
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const [base, setBase] = useState({ revision: detail.revision, draft: detail.draft })
  const [form, setForm] = useState(detail.draft)
  if (detail.revision > base.revision) {
    setForm(mergeDraft(base.draft, form, detail.draft))
    setBase({ revision: detail.revision, draft: detail.draft })
  }
  const set = (patch: Partial<EnvironmentDraft>) => setForm((current) => ({ ...current, ...patch }))
  const unsaved = draftChanged(base.draft, form)
  const busy = preparing(detail)
  const ceiling = detail.egress_ceiling
  const published = detail.publish?.status === 'published' && detail.publish.revision === detail.revision && !unsaved

  const show = (next: CloudEnvironmentDetail) => {
    queryClient.setQueryData(keys.cloudEnvironment(detail.id), next)
    void queryClient.invalidateQueries({ queryKey: keys.cloudEnvironments, exact: true })
  }
  const saveDraft = async () => {
    const sent = form
    const saved = await saveEnvironmentDraft(workspaceID, detail.id, base.revision, sent)
    setForm((current) => mergeDraft(sent, current, saved.draft))
    setBase({ revision: saved.revision, draft: saved.draft })
    show(saved)
    return saved
  }
  // A stale revision is the setup agent's or another window's save: loading it
  // merges it under the edits here, which the next save then writes.
  const fail = async (error: Error) => {
    if (error instanceof ApiError && error.status === 409) {
      const latest = await queryClient.fetchQuery(environmentQuery(detail.id)).catch(() => undefined)
      if (latest && latest.revision > base.revision) {
        toast('This draft changed elsewhere. Your edits are kept; save again.', 'danger')
        return
      }
    }
    toast(error.message, 'danger')
  }
  const save = useMutation({ mutationFn: saveDraft, onError: fail })
  const prepare = useMutation({
    mutationFn: async (start: typeof publishEnvironment) => {
      const revision = unsaved ? (await saveDraft()).revision : base.revision
      return start(workspaceID, detail.id, revision)
    },
    onSuccess: show,
    onError: fail,
  })
  const pending = save.isPending || prepare.isPending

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
        <Section title="Scripts">
          <Card>
            <EditRow
              label="Install script"
              info="Runs once when the environment is published. What it installs is saved, so threads start with it already in place."
              summary={form.install_script.trim() ? firstLine(form.install_script) : 'Not set'}
            >
              <TextArea
                mono
                aria-label="Install script"
                rows={6}
                value={form.install_script}
                placeholder="npm ci"
                onChange={(event) => set({ install_script: event.target.value })}
              />
            </EditRow>
            <EditRow
              label="Start skill"
              info="Instructions the agent reads at the start of every thread in this environment."
              summary={form.start_skill.trim() ? firstLine(form.start_skill) : 'Not set'}
            >
              <TextArea
                aria-label="Start skill"
                rows={6}
                value={form.start_skill}
                placeholder="How to run, test and check this project"
                onChange={(event) => set({ start_skill: event.target.value })}
              />
            </EditRow>
          </Card>
          {detail.test ? (
            <TestResult
              test={detail.test}
              onAllow={(domain) => set({
                egress: { ...form.egress, additional_allowed_domains: [...new Set([...form.egress.additional_allowed_domains, domain])] },
              })}
            />
          ) : null}
        </Section>
        <Section title="Public internet access">
          <Card>
            <Row label="Enable all public internet access">
              <Switch
                aria-label="Enable all public internet access"
                checked={form.egress.all && ceiling === 'full'}
                disabled={ceiling !== 'full'}
                onChange={(all) => set({ egress: { ...form.egress, all } })}
              />
            </Row>
            {form.egress.all && ceiling === 'full' ? null : (
              <>
                <Row label="Enable package manager domains" info={detail.package_manager_domains.join(', ')}>
                  <Switch
                    aria-label="Enable package manager domains"
                    checked={form.egress.package_manager_domains && ceiling !== 'no_internet'}
                    disabled={ceiling === 'no_internet'}
                    onChange={(package_manager_domains) => set({ egress: { ...form.egress, package_manager_domains } })}
                  />
                </Row>
                <EditRow label="Additional allowed domains" summary={domainSummary(form.egress.additional_allowed_domains)}>
                  <DomainsField
                    key={form.egress.additional_allowed_domains.join(' ')}
                    domains={form.egress.additional_allowed_domains}
                    disabled={ceiling === 'no_internet'}
                    onChange={(additional_allowed_domains) => set({ egress: { ...form.egress, additional_allowed_domains } })}
                  />
                </EditRow>
              </>
            )}
          </Card>
          {CEILING_NOTE[ceiling] ? <div className="mt-1.5"><Hint>{CEILING_NOTE[ceiling]}</Hint></div> : null}
        </Section>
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
        <Button disabled={pending || busy} onClick={() => prepare.mutate(testEnvironment)}>Test in sandbox</Button>
        <Button disabled={!unsaved || pending} onClick={() => save.mutate()}>Save draft</Button>
        {published ? (
          <Button variant="primary" onClick={() => void navigate({ to: '/new', search: { environment: detail.id } })}>
            Start new thread
          </Button>
        ) : (
          <Button variant="primary" disabled={pending || busy || !form.name.trim()} onClick={() => prepare.mutate(publishEnvironment)}>
            Publish
          </Button>
        )}
      </footer>
    </div>
  )
}

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0]
}

function domainSummary(domains: string[]): string {
  if (!domains.length) return 'No additional domains'
  return domains.length === 1 ? domains[0] : `${domains.length} domains`
}

// Typed freely and read as domains on blur; the field remounts on the result.
function DomainsField({ domains, disabled, onChange }: {
  domains: string[]
  disabled: boolean
  onChange: (domains: string[]) => void
}) {
  const [text, setText] = useState(domains.join('\n'))
  return (
    <>
      <TextArea
        mono
        aria-label="Additional allowed domains"
        rows={3}
        value={text}
        disabled={disabled}
        placeholder="api.example.com"
        onChange={(event) => setText(event.target.value)}
        onBlur={() => onChange(parseDomains(text))}
      />
      <Hint>One per line. Use *.example.com to include subdomains.</Hint>
    </>
  )
}

const TEST_LABEL = { running: 'Testing in a sandbox…', passed: 'Test passed', failed: 'Test failed' }

function TestResult({ test, onAllow }: { test: EnvironmentTest; onAllow: (domain: string) => void }) {
  return (
    <div className="mt-2 space-y-1.5">
      <p className={`text-[12.5px] ${test.status === 'failed' ? 'text-danger' : 'text-ink-2'}`}>
        {TEST_LABEL[test.status]}
        {test.stale ? <span className="text-ink-3"> · before your latest changes</span> : null}
      </p>
      {test.log ? (
        <pre className="max-h-48 overflow-auto rounded-control bg-ink/[0.04] px-3 py-2 font-mono text-[11.5px] leading-5 whitespace-pre-wrap text-ink-2">{test.log}</pre>
      ) : null}
      {test.blocked_domains?.map((domain) => (
        <div key={domain} className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <span className="min-w-0 flex-1 truncate">Blocked: {domain}</span>
          <Button size="sm" onClick={() => onAllow(domain)}>Allow</Button>
        </div>
      ))}
    </div>
  )
}
