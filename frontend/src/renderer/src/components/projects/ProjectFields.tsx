import { Check, X } from 'lucide-react'
import { useEffect, useEffectEvent, useState } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { AddGitHubRepository, RepositoryRows } from '@/components/cloud/GitHubRepoPicker'
import { MemberPicker, type PickedMember } from '@/components/cloud/MemberPicker'
import { Section } from '@/components/environments/EnvironmentParts'
import { AgentModelControls, useNewThreadControls } from '@/components/session/useNewThreadControls'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { Select, type SelectOption } from '@/components/ui/Select'
import type { CloudGitRepoSpec } from '@/lib/api/cloudThreadRepos'
import type { ProjectVisibility } from '@/lib/api/projects'
import { useCloudSession } from '@/lib/cloudSession'
import { activeCloudWorkspace } from '@/lib/cloudWorkspaceDisplay'

// The settings of a project, each a controlled field: the New project form
// holds them until it creates, the project page saves each as it changes.

const ACCESS_ORDER: ProjectVisibility[] = ['private', 'selected', 'team']
export const FIELD_LABEL = 'mb-2 block text-[13px] font-medium text-ink'

// `value` is "<runtime>/<model>", empty for no default.
export function DefaultModelField({ value, canEdit, onChange }: {
  value: string
  canEdit: boolean
  onChange: (value: string) => void
}) {
  const models = useNewThreadControls(undefined, { preset: value, detached: true })
  // A pick settles into the controls on the next render; report it from there.
  const [picked, setPicked] = useState(false)
  const report = useEffectEvent(() => {
    setPicked(false)
    if (models.runtime) onChange(`${models.runtime}/${models.model}`)
  })
  useEffect(() => {
    if (picked) report()
  }, [picked])

  return (
    <div>
      <span className={FIELD_LABEL}>Default model</span>
      {value || !models.runtimeAvailable ? (
        <div className="flex items-center gap-1">
          <AgentModelControls
            controls={{
              ...models,
              effortOptions: [],
              fastMode: undefined,
              selectRuntime: (runtime) => {
                models.selectRuntime(runtime)
                setPicked(true)
              },
              setSelection: (selection) => {
                models.setSelection(selection)
                setPicked(true)
              },
            }}
            placement="below"
            disabled={!canEdit}
          />
          {canEdit && value ? (
            <Button variant="ghost" size="sm" aria-label="No default model" onClick={() => onChange('')}>
              <X size={13} />
            </Button>
          ) : null}
        </div>
      ) : canEdit ? (
        <Button variant="secondary" size="sm" onClick={() => setPicked(true)}>
          Choose a model
        </Button>
      ) : (
        <p className="text-[13px] text-ink-3">None</p>
      )}
    </div>
  )
}

export function RepositoriesField({ value, canEdit, includePersonal, onChange }: {
  value: CloudGitRepoSpec[]
  canEdit: boolean
  includePersonal: boolean
  onChange: (repos: CloudGitRepoSpec[]) => void
}) {
  if (!canEdit && !value.length) return null
  return (
    <Section
      title="Repositories"
      info="Cloud chats in this project start with these."
      action={canEdit ? (
        <AddGitHubRepository value={value} includePersonal={includePersonal} onSelect={(repo) => onChange([...value, repo])} />
      ) : null}
    >
      {value.length ? (
        <div className="rounded-card bg-surface">
          <RepositoryRows value={value} onChange={onChange} />
        </div>
      ) : null}
    </Section>
  )
}

export function AccessField({ visibility, members, creatorId, canEdit, onVisibility, onMembers }: {
  visibility: ProjectVisibility
  members: PickedMember[]
  creatorId?: string
  canEdit: boolean
  onVisibility: (visibility: ProjectVisibility) => void
  onMembers: (members: PickedMember[]) => void
}) {
  const cloud = useCloudSession()
  const description: Record<ProjectVisibility, string> = {
    private: 'Only you',
    selected: 'You and the people you add',
    team: `All members of ${activeCloudWorkspace(cloud)?.org_name?.trim() || 'this workspace'}`,
  }
  return (
    <div>
      <span className={FIELD_LABEL}>Who has access</span>
      <div role="radiogroup" aria-label="Who has access" className="rounded-card bg-surface">
        {ACCESS_ORDER.map((value) => {
          const { label, Icon } = ACCESS[value]
          const active = visibility === value
          return (
            <div key={value} className="group/option border-t border-border first:border-t-0">
              <button
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onVisibility(value)}
                className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left transition-colors duration-150 enabled:hover:bg-ink/[0.03] disabled:cursor-default group-first/option:rounded-t-card group-last/option:rounded-b-card"
              >
                <Icon size={16} className={`shrink-0 transition-colors duration-150 ${active ? 'text-ink' : 'text-ink-3'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-ink">{label}</span>
                  <span className="mt-0.5 block truncate text-[12px] text-ink-3">{description[value]}</span>
                </span>
                <span
                  aria-hidden
                  className={`grid size-[18px] shrink-0 place-items-center rounded-full transition-colors duration-150 ${
                    active ? 'bg-primary text-on-primary' : 'ring-1 ring-ink/20 ring-inset'
                  }`}
                >
                  {active ? <Check size={11} strokeWidth={3} /> : null}
                </span>
              </button>
              {value === 'selected' ? (
                <Collapse open={active}>
                  <div className="px-3.5 pb-3.5">
                    <MemberPicker
                      selected={members}
                      onChange={onMembers}
                      excludeUserIds={creatorId ? [creatorId] : []}
                      canAddTeamMember={cloud.user?.role === 'admin'}
                      placeholder="Add people by name or email"
                      disabled={!canEdit}
                    />
                  </div>
                </Collapse>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function EnvironmentField({ value, options, disabled, onChange }: {
  value: string
  options: SelectOption[]
  disabled: boolean
  onChange: (id: string) => void
}) {
  return (
    <div>
      <span className={FIELD_LABEL}>Environment</span>
      <Select variant="field" aria-label="Environment" value={value} options={options} onChange={onChange} disabled={disabled} />
      <p className="mt-2 text-[12px] text-ink-3">The repositories and tools new chats in this project start with.</p>
    </div>
  )
}
