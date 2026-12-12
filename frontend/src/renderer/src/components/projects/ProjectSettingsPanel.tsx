import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useProjectEnvironment } from '@/components/environments/ProjectEnvironment'
import { Button } from '@/components/ui/Button'
import type { EditedProject, ProjectInput } from '@/lib/api/projects'
import { useCloudSession, useIsCloudOnly } from '@/lib/cloudSession'
import { selectedProjectMembers } from '@/lib/projectSettings'
import { DeleteProjectDialog } from './DeleteProjectDialog'
import { AccessField, DefaultModelField, EnvironmentField, RepositoriesField } from './ProjectFields'
import { ProjectFoldersSection } from './ProjectFolders'

// A project's settings on its own page. Each one saves as it changes; `project`
// is the full record, so who has access is known before it can be edited.
export function ProjectSettingsPanel({ project, save, onDeleted }: {
  project: EditedProject
  save: (draft: ProjectInput, show?: Partial<EditedProject>) => void
  onDeleted: () => void
}) {
  const cloud = useCloudSession()
  const cloudOnly = useIsCloudOnly()
  const cloudProject = cloud.active || cloudOnly
  const canEdit = project.role === 'admin'
  const visibility = project.visibility ?? 'selected'
  const environment = useProjectEnvironment(visibility, project.default_environment_id, project.id)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const repos = project.repos ?? []
  const folders = project.local_folders ?? []
  const members = selectedProjectMembers(project).map((member) => ({
    user_id: member.user_id,
    email: member.email ?? '',
    display_name: member.display_name ?? member.email ?? member.user_id,
  }))

  return (
    <fieldset disabled={!canEdit} className="min-w-0 space-y-6">
      <DefaultModelField value={project.default_model} canEdit={canEdit} onChange={(default_model) => save({ default_model })} />
      <RepositoriesField
        value={repos}
        canEdit={canEdit}
        includePersonal={!cloudProject || visibility === 'private'}
        onChange={(next) => save({ repos: next })}
      />
      {canEdit || folders.length ? <ProjectFoldersSection folders={folders} onChange={(local_folders) => save({ local_folders })} /> : null}
      {cloudProject ? (
        <AccessField
          visibility={visibility}
          members={members}
          creatorId={project.created_by}
          canEdit={canEdit}
          onVisibility={(next) => save({ visibility: next, default_environment_id: environment.under(next) })}
          onMembers={(next) => save({ member_user_ids: next.map((member) => member.user_id) }, { members: next })}
        />
      ) : null}
      {cloudProject && environment.field ? (
        <EnvironmentField {...environment.field} disabled={!canEdit} onChange={(default_environment_id) => save({ default_environment_id })} />
      ) : null}
      {canEdit ? (
        <Button variant="danger" size="sm" onClick={() => setConfirmDelete(true)}>
          <Trash2 size={13} />
          Delete project
        </Button>
      ) : null}
      {confirmDelete ? <DeleteProjectDialog project={project} onClose={() => setConfirmDelete(false)} onDeleted={onDeleted} /> : null}
    </fieldset>
  )
}
