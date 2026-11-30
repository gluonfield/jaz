import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { FolderOpen, type LucideIcon, Pencil, SquarePen, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { DeleteSpaceDialog, RemoveProjectDialog } from '@/components/projects/RemoveProjectDialog'
import { RenameProjectDialog } from '@/components/projects/RenameProjectDialog'
import { SpaceModal } from '@/components/projects/SpaceModal'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { spaceQuery, type CloudSpace } from '@/lib/api/cloudSpaces'
import type { Project } from '@/lib/api/sessions'
import { useIsCloudViewer } from '@/lib/cloudSession'

type MenuState = { point: { x: number; y: number } | null; onClose: () => void }
type ProjectAction = { label: string; icon: LucideIcon; disabled?: boolean; onSelect: () => void }

// The right-click / press-and-hold menu of a sidebar project. The destructive
// action sits apart at the bottom.
function ProjectMenu({
  label,
  point,
  onClose,
  actions,
  destructive,
}: MenuState & { label: string; actions: ProjectAction[]; destructive?: ProjectAction }) {
  if (!point) return null
  const row = (action: ProjectAction, danger = false) => (
    <MenuRow
      key={action.label}
      role="menuitem"
      disabled={action.disabled}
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
    <ContextMenu point={point} onClose={onClose}>
      <div role="menu" aria-label={label}>
        {actions.map((action) => row(action))}
        {destructive ? <div className="mt-1 border-t border-border/60 pt-1">{row(destructive, true)}</div> : null}
      </div>
    </ContextMenu>
  )
}

export function LocalProjectActions({
  project,
  point,
  onClose,
}: MenuState & { project: Pick<Project, 'name' | 'path'> }) {
  const navigate = useNavigate()
  const [dialog, setDialog] = useState<'rename' | 'remove' | null>(null)
  const closeDialog = () => setDialog(null)

  return (
    <>
      <ProjectMenu
        label={project.name}
        point={point}
        onClose={onClose}
        actions={[
          { label: 'New chat', icon: SquarePen, onSelect: () => void navigate({ to: '/new', search: { project: project.path } }) },
          { label: 'Rename', icon: Pencil, onSelect: () => setDialog('rename') },
        ]}
        destructive={{ label: 'Remove', icon: Trash2, onSelect: () => setDialog('remove') }}
      />
      {dialog === 'rename' ? <RenameProjectDialog project={project} onClose={closeDialog} /> : null}
      {dialog === 'remove' ? <RemoveProjectDialog project={project} onClose={closeDialog} /> : null}
    </>
  )
}

// The project modal needs the full record: the sidebar's list omits members,
// and saving without them would drop "Specific people".
export function CloudProjectActions({ space, point, onClose }: MenuState & { space: CloudSpace }) {
  const navigate = useNavigate()
  const pathname = useLocation({ select: (location) => location.pathname })
  const isViewer = useIsCloudViewer()
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null)
  const canEdit = !isViewer && space.can_edit !== false
  const detail = useQuery({ ...spaceQuery(space.id), enabled: canEdit && (point !== null || dialog === 'edit') })
  const closeDialog = () => setDialog(null)
  const leaveDeleted = () => {
    if (pathname === `/spaces/${space.id}`) void navigate({ to: '/new' })
  }
  const open: ProjectAction = {
    label: 'Open project',
    icon: FolderOpen,
    onSelect: () => void navigate({ to: '/spaces/$spaceId', params: { spaceId: space.id } }),
  }

  return (
    <>
      <ProjectMenu
        label={space.name}
        point={point}
        onClose={onClose}
        actions={isViewer ? [open] : [
          { label: 'New chat', icon: SquarePen, onSelect: () => void navigate({ to: '/new', search: { space: space.id } }) },
          open,
          ...(canEdit ? [{ label: 'Edit project', icon: Pencil, disabled: !detail.data, onSelect: () => setDialog('edit') }] : []),
        ]}
        destructive={canEdit ? { label: 'Delete', icon: Trash2, onSelect: () => setDialog('delete') } : undefined}
      />
      {dialog === 'edit' && detail.data ? (
        <SpaceModal space={detail.data} onClose={closeDialog} onDeleted={leaveDeleted} />
      ) : null}
      {dialog === 'delete' ? <DeleteSpaceDialog space={space} onClose={closeDialog} onDeleted={leaveDeleted} /> : null}
    </>
  )
}
