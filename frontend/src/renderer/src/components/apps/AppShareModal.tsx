import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Folder } from 'lucide-react'
import { useState } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { PublicLinkControl } from '@/components/share/PublicLinkControl'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/toast'
import { hasBundle, patchApp, type AppVisibility, type JazApp } from '@/lib/api/apps'
import { orgMembersQuery } from '@/lib/api/cloudMembers'
import { projectsQuery } from '@/lib/api/projects'
import { useCanSharePublicly } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

const VISIBILITY_OPTIONS: { id: AppVisibility; label: string; Icon: typeof Folder }[] = [
  { id: 'private', ...ACCESS.private },
  { id: 'selected', ...ACCESS.selected },
  { id: 'space', label: 'Project', Icon: Folder },
  { id: 'team', ...ACCESS.team },
]

// Who in the Cloud workspace can open an app or board, and an app's public link.
export function AppShareModal({ app, onClose }: { app: JazApp; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const editable = app.can_edit !== false
  const publicLink = useCanSharePublicly(app.owner_user_id) && hasBundle(app)

  const [visibility, setVisibility] = useState<AppVisibility>(app.visibility)
  const [projectId, setProjectId] = useState(app.space_id ?? '')
  const [memberIds, setMemberIds] = useState<string[]>(app.members?.map((m) => m.user_id) ?? [])

  const projects = useQuery(projectsQuery)
  const members = useQuery({ ...orgMembersQuery(), enabled: visibility === 'selected' })

  const saveMutation = useMutation({
    mutationFn: () =>
      patchApp(app.id, {
        visibility,
        space_id: visibility === 'space' ? projectId || null : null,
        member_user_ids: visibility === 'selected' ? memberIds : undefined,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.appsRoot })
      toast('Updated sharing')
      onClose()
    },
  })

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title={`Share ${app.title}`}
      footer={
        <>
          <div className="min-w-0 truncate text-[12px] text-danger">
            {saveMutation.isError ? saveMutation.error.message : ''}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            {editable ? (
              <Button
                variant="primary"
                disabled={saveMutation.isPending || (visibility === 'space' && !projectId)}
                onClick={() => saveMutation.mutate()}
              >
                {saveMutation.isPending ? 'Saving…' : 'Save'}
              </Button>
            ) : null}
          </div>
        </>
      }
    >
      <div className="text-[13px]">
        <div className="grid grid-cols-2 gap-1.5">
          {VISIBILITY_OPTIONS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              disabled={!editable}
              onClick={() => setVisibility(id)}
              className={`flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-2 text-[12px] font-medium ${
                visibility === id
                  ? 'border-primary bg-primary-soft text-ink'
                  : 'border-border bg-bg text-ink-2 hover:bg-surface'
              }`}
            >
              <Icon size={13} />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>

        {visibility === 'space' ? (
          <select
            aria-label="Project"
            value={projectId}
            disabled={!editable}
            onChange={(e) => setProjectId(e.target.value)}
            className="mt-2 w-full rounded-control border border-border bg-bg px-2.5 py-1.5 text-[12.5px] text-ink"
          >
            <option value="">Select a project…</option>
            {(projects.data ?? []).map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
        ) : null}

        {visibility === 'selected' ? (
          <div className="mt-2 max-h-28 space-y-1 overflow-y-auto rounded-control border border-border bg-surface p-2">
            {(members.data ?? []).map((m) => (
              <label key={m.id} className="flex cursor-pointer items-center gap-2 text-[12px]">
                <input
                  type="checkbox"
                  disabled={!editable}
                  checked={memberIds.includes(m.id)}
                  onChange={() =>
                    setMemberIds((cur) =>
                      cur.includes(m.id) ? cur.filter((id) => id !== m.id) : [...cur, m.id],
                    )
                  }
                  className="accent-primary"
                />
                <span className="truncate font-medium text-ink">{m.display_name || m.email}</span>
              </label>
            ))}
          </div>
        ) : null}

        {publicLink ? (
          <div className="mt-4 border-t border-border pt-4">
            <PublicLinkControl target={{ kind: 'app', id: app.id }} changedAt={app.updated_at} />
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
