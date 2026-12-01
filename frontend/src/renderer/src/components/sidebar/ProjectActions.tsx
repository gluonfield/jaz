import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, FolderOpen, type LucideIcon, Pencil, SquarePen, Star, StarOff, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { DeleteProjectDialog } from '@/components/projects/DeleteProjectDialog'
import { ProjectModal } from '@/components/projects/ProjectModal'
import { useUpdateProject } from '@/components/projects/projectMutations'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { projectQuery, type Project } from '@/lib/api/projects'
import { useIsCloudViewer } from '@/lib/cloudSession'

type ProjectAction = { label: string; icon: LucideIcon; onSelect: () => void }

// The right-click / press-and-hold menu of a sidebar project. Delete sits apart at the bottom.
export function ProjectActions({
  project,
  point,
  onClose,
}: {
  project: Project
  point: { x: number; y: number } | null
  onClose: () => void
}) {
  const navigate = useNavigate()
  const pathname = useLocation({ select: (location) => location.pathname })
  const isViewer = useIsCloudViewer()
  const update = useUpdateProject()
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null)
  const canEdit = !isViewer && project.can_edit !== false
  // Loads the record Edit opens with while the menu is up.
  useQuery({ ...projectQuery(project.id), enabled: canEdit && point !== null })
  const closeDialog = () => setDialog(null)
  const leaveDeleted = () => {
    if (pathname === `/spaces/${project.id}`) void navigate({ to: '/new' })
  }
  const toggle = (field: 'starred' | 'archived') => update.mutate({ id: project.id, input: { [field]: !project[field] } })
  const actions: ProjectAction[] = [
    { label: 'Open', icon: FolderOpen, onSelect: () => void navigate({ to: '/spaces/$spaceId', params: { spaceId: project.id } }) },
    ...(isViewer ? [] : [{ label: 'New chat', icon: SquarePen, onSelect: () => void navigate({ to: '/new', search: { space: project.id } }) }]),
    ...(canEdit ? [{ label: 'Edit', icon: Pencil, onSelect: () => setDialog('edit') }] : []),
    ...(canEdit && project.starred !== undefined && !project.archived
      ? [{ label: project.starred ? 'Unstar' : 'Star', icon: project.starred ? StarOff : Star, onSelect: () => toggle('starred') }]
      : []),
    ...(canEdit && project.archived !== undefined
      ? [{ label: project.archived ? 'Unarchive' : 'Archive', icon: project.archived ? ArchiveRestore : Archive, onSelect: () => toggle('archived') }]
      : []),
  ]
  const row = (action: ProjectAction, danger = false) => (
    <MenuRow
      key={action.label}
      role="menuitem"
      onClick={() => {
        onClose()
        action.onSelect()
      }}
    >
      <span className={`flex items-center gap-2 ${danger ? 'text-danger' : ''}`}>
        <action.icon size={13} />
        {action.label}
      </span>
    </MenuRow>
  )

  return (
    <>
      {point ? (
        <ContextMenu point={point} onClose={onClose}>
          <div role="menu" aria-label={project.name}>
            {actions.map((action) => row(action))}
            {canEdit ? (
              <div className="mt-1 border-t border-border/60 pt-1">
                {row({ label: 'Delete', icon: Trash2, onSelect: () => setDialog('delete') }, true)}
              </div>
            ) : null}
          </div>
        </ContextMenu>
      ) : null}
      {dialog === 'edit' ? <ProjectModal project={project} onClose={closeDialog} onDeleted={leaveDeleted} /> : null}
      {dialog === 'delete' ? <DeleteProjectDialog project={project} onClose={closeDialog} onDeleted={leaveDeleted} /> : null}
    </>
  )
}
