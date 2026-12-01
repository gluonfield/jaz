import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import type { Project } from '@/lib/api/projects'
import { useDeleteProject } from './projectMutations'

export function DeleteProjectDialog({
  project,
  onClose,
  onDeleted,
}: {
  project: Project
  onClose: () => void
  onDeleted: () => void
}) {
  const remove = useDeleteProject(() => {
    onClose()
    onDeleted()
  })
  return (
    <Modal
      open
      onClose={() => {
        if (!remove.isPending) onClose()
      }}
      title="Delete project"
      size="sm"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => remove.mutate(project)} disabled={remove.isPending}>
            {remove.isPending ? 'Deleting…' : 'Delete'}
          </Button>
        </div>
      }
    >
      <p className="text-[13px] text-ink-2">
        Delete <span className="font-medium text-ink">{project.name}</span>? Its files, instructions and memory are
        deleted. Its chats stay.
      </p>
      {remove.error ? <p className="mt-2 text-[12px] text-danger">{remove.error.message}</p> : null}
    </Modal>
  )
}
