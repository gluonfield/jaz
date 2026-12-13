import { useLocation, useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, FolderOpen, SquarePen, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { DeleteProjectDialog } from '@/components/projects/DeleteProjectDialog'
import { useUpdateProject } from '@/components/projects/projectMutations'
import { ActionContextMenu, type MenuAction } from '@/components/ui/ActionMenu'
import type { Project } from '@/lib/api/projects'

// What can be done with a project wherever it is listed; its settings are
// edited on its own page. Render `dialog` beside the menu.
export function useProjectActions(project: Project) {
  const navigate = useNavigate()
  const pathname = useLocation({ select: (location) => location.pathname })
  const update = useUpdateProject(project.id)
  const [deleting, setDeleting] = useState(false)
  const actions: MenuAction[] = [
    { label: 'Open', icon: FolderOpen, onSelect: () => void navigate({ to: '/spaces/$spaceId', params: { spaceId: project.id } }) },
    ...(project.role === 'viewer' ? [] : [{ label: 'New chat', icon: SquarePen, onSelect: () => void navigate({ to: '/new', search: { space: project.id } }) }]),
    ...(project.role === 'admin'
      ? [
          { label: project.archived ? 'Unarchive' : 'Archive', icon: project.archived ? ArchiveRestore : Archive, onSelect: () => update.mutate({ archived: !project.archived }) },
          { label: 'Delete', icon: Trash2, danger: true, onSelect: () => setDeleting(true) },
        ]
      : []),
  ]
  return {
    actions,
    dialog: deleting ? (
      <DeleteProjectDialog
        project={project}
        onClose={() => setDeleting(false)}
        onDeleted={() => {
          if (pathname === `/spaces/${project.id}`) void navigate({ to: '/new' })
        }}
      />
    ) : null,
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
  return (
    <>
      <ActionContextMenu label={project.name} actions={actions} point={point} onClose={onClose} />
      {dialog}
    </>
  )
}
