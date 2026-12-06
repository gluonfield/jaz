import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, FolderOpen, Pencil, SquarePen, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { DeleteProjectDialog } from '@/components/projects/DeleteProjectDialog'
import { ProjectModal } from '@/components/projects/ProjectModal'
import { useUpdateProject } from '@/components/projects/projectMutations'
import { ActionContextMenu, type MenuAction } from '@/components/ui/ActionMenu'
import { projectQuery, type Project } from '@/lib/api/projects'

// What can be done with a project wherever it is listed, and the dialogs those
// actions open. Render `dialog` beside the menu.
export function useProjectActions(project: Project) {
  const navigate = useNavigate()
  const pathname = useLocation({ select: (location) => location.pathname })
  const update = useUpdateProject()
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null)
  const closeDialog = () => setDialog(null)
  const leaveDeleted = () => {
    if (pathname === `/spaces/${project.id}`) void navigate({ to: '/new' })
  }
  const actions: MenuAction[] = [
    { label: 'Open', icon: FolderOpen, onSelect: () => void navigate({ to: '/spaces/$spaceId', params: { spaceId: project.id } }) },
    ...(project.role === 'viewer' ? [] : [{ label: 'New chat', icon: SquarePen, onSelect: () => void navigate({ to: '/new', search: { space: project.id } }) }]),
    ...(project.role === 'admin'
      ? [
          { label: 'Edit', icon: Pencil, onSelect: () => setDialog('edit') },
          { label: project.archived ? 'Unarchive' : 'Archive', icon: project.archived ? ArchiveRestore : Archive, onSelect: () => update.mutate({ id: project.id, input: { archived: !project.archived } }) },
          { label: 'Delete', icon: Trash2, danger: true, onSelect: () => setDialog('delete') },
        ]
      : []),
  ]
  return {
    actions,
    dialog: (
      <>
        {dialog === 'edit' ? <ProjectModal project={project} onClose={closeDialog} onDeleted={leaveDeleted} /> : null}
        {dialog === 'delete' ? <DeleteProjectDialog project={project} onClose={closeDialog} onDeleted={leaveDeleted} /> : null}
      </>
    ),
  }
}

// The right-click / press-and-hold menu of a project.
export function ProjectActions({
  project,
  point,
  onClose,
}: {
  project: Project
  point: { x: number; y: number } | null
  onClose: () => void
}) {
  const { actions, dialog } = useProjectActions(project)
  // Loads the record Edit opens with while the menu is up.
  useQuery({ ...projectQuery(project.id), enabled: project.role === 'admin' && point !== null })
  return (
    <>
      <ActionContextMenu label={project.name} actions={actions} point={point} onClose={onClose} />
      {dialog}
    </>
  )
}
