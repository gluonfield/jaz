import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useDeleteSpace } from '@/components/projects/SpaceModal'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import type { CloudSpace } from '@/lib/api/cloudSpaces'
import { deleteProject, type Project } from '@/lib/api/sessions'
import { keys } from '@/lib/query/keys'

function ConfirmRemoval({
  title,
  action,
  removal,
  onConfirm,
  onClose,
  children,
}: {
  title: string
  action: string
  removal: { isPending: boolean; error: Error | null }
  onConfirm: () => void
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Modal
      open
      onClose={() => {
        if (!removal.isPending) onClose()
      }}
      title={title}
      size="sm"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={removal.isPending}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={removal.isPending}>
            {action}
          </Button>
        </div>
      }
    >
      <p className="text-[13px] text-ink-2">{children}</p>
      {removal.error ? <p className="mt-2 text-[12px] text-danger">{removal.error.message}</p> : null}
    </Modal>
  )
}

export function RemoveProjectDialog({
  project,
  onClose,
  onRemoved,
}: {
  project: Pick<Project, 'name' | 'path'>
  onClose: () => void
  onRemoved?: () => void
}) {
  const queryClient = useQueryClient()
  const remove = useMutation({
    mutationFn: () => deleteProject(project.path),
    onSuccess: (projects) => {
      queryClient.setQueryData(keys.projects, projects)
      onRemoved?.()
      onClose()
    },
  })
  return (
    <ConfirmRemoval
      title="Remove project"
      action={remove.isPending ? 'Removing…' : 'Remove'}
      removal={remove}
      onConfirm={() => remove.mutate()}
      onClose={onClose}
    >
      Remove <span className="font-medium text-ink">{project.name}</span> from your projects? This only takes it
      off the list — the folder and its files stay on disk.
    </ConfirmRemoval>
  )
}

export function DeleteSpaceDialog({
  space,
  onClose,
  onDeleted,
}: {
  space: CloudSpace
  onClose: () => void
  onDeleted: () => void
}) {
  const remove = useDeleteSpace(() => {
    onDeleted()
    onClose()
  })
  return (
    <ConfirmRemoval
      title="Delete project"
      action={remove.isPending ? 'Deleting…' : 'Delete'}
      removal={remove}
      onConfirm={() => remove.mutate(space)}
      onClose={onClose}
    >
      Delete <span className="font-medium text-ink">{space.name}</span>? Chats stay private; sources are removed.
    </ConfirmRemoval>
  )
}
