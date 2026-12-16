import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2 } from 'lucide-react'
import { useState } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { PublicLinkControl } from '@/components/share/PublicLinkControl'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { useToast } from '@/components/ui/toast'
import { hasBundle, patchApp, type AppVisibility, type JazApp } from '@/lib/api/apps'
import { orgMembersQuery } from '@/lib/api/cloudMembers'
import { projectsQuery } from '@/lib/api/projects'
import { useCanSharePublicly } from '@/lib/cloudSession'
import { displayTitle } from '@/lib/format/title'
import { keys } from '@/lib/query/keys'

const VISIBILITY_OPTIONS: { value: AppVisibility; label: string }[] = [
  { value: 'private', label: ACCESS.private.label },
  { value: 'selected', label: ACCESS.selected.label },
  { value: 'space', label: 'Project' },
  { value: 'team', label: ACCESS.team.label },
]

interface Access {
  visibility: AppVisibility
  projectId: string
  memberIds: string[]
}

// Who can open an app: people in the Cloud workspace, and anyone on the web
// with its public link. Each change applies as it is made.
export function AppShareModal({ app, onClose }: { app: JazApp; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const editable = app.can_edit !== false
  const publicLink = useCanSharePublicly(app.owner_user_id) && hasBundle(app)
  const [access, setAccess] = useState<Access>({
    visibility: app.visibility,
    projectId: app.space_id ?? '',
    memberIds: app.members?.map((member) => member.user_id) ?? [],
  })
  const projects = useQuery({ ...projectsQuery, enabled: access.visibility === 'space' })
  const members = useQuery({ ...orgMembersQuery(), enabled: access.visibility === 'selected' })
  const save = useMutation({
    mutationFn: ({ visibility, projectId, memberIds }: Access) =>
      patchApp(app.id, {
        visibility,
        space_id: visibility === 'space' ? projectId : null,
        member_user_ids: visibility === 'selected' ? memberIds : undefined,
      }),
    scope: { id: `app:${app.id}` },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.appsRoot }),
    onError: (error) => toast(error.message, 'danger'),
  })
  const change = (patch: Partial<Access>) => {
    const previous = access
    const next = { ...access, ...patch }
    setAccess(next)
    // An app is shared with a project only once one is chosen.
    if (next.visibility !== 'space' || next.projectId) save.mutate(next, { onError: () => setAccess(previous) })
  }

  return (
    <Modal open onClose={onClose} size="sm" title={`Share ${displayTitle(app.title)}`}>
      <div className="flex flex-col gap-4 text-[13px]">
        <section aria-label="Workspace">
          <div className="flex items-center gap-3">
            <Building2 size={16} className="shrink-0 text-ink-2" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-ink">Workspace</div>
              <div className="text-[12px] text-ink-3">People signed in to Jaz</div>
            </div>
            <Select
              aria-label="Who in the workspace can open it"
              value={access.visibility}
              options={VISIBILITY_OPTIONS}
              disabled={!editable}
              onChange={(visibility) => change({ visibility: visibility as AppVisibility })}
            />
          </div>
          {access.visibility === 'space' ? (
            <div className="mt-2.5 pl-7">
              <Select
                variant="field"
                aria-label="Project"
                value={access.projectId}
                options={[{ value: '', label: 'Choose a project' }, ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.name }))]}
                disabled={!editable}
                onChange={(projectId) => change({ projectId })}
              />
            </div>
          ) : null}
          {access.visibility === 'selected' ? (
            <div className="mt-2.5 ml-7 max-h-32 overflow-y-auto rounded-control bg-surface p-1 ring-1 ring-border">
              {(members.data ?? []).map((member) => (
                <label key={member.id} className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 hover:bg-surface-2">
                  <input
                    type="checkbox"
                    disabled={!editable}
                    checked={access.memberIds.includes(member.id)}
                    onChange={() =>
                      change({
                        memberIds: access.memberIds.includes(member.id)
                          ? access.memberIds.filter((id) => id !== member.id)
                          : [...access.memberIds, member.id],
                      })
                    }
                    className="accent-primary"
                  />
                  <span className="truncate text-[12.5px] text-ink">{member.display_name || member.email}</span>
                </label>
              ))}
            </div>
          ) : null}
        </section>
        {publicLink ? (
          <>
            <div className="h-px bg-border" />
            <PublicLinkControl target={{ kind: 'app', id: app.id }} changedAt={app.updated_at} />
          </>
        ) : null}
      </div>
    </Modal>
  )
}
