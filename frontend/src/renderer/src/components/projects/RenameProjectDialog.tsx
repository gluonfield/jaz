import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { renameProject, type Project } from '@/lib/api/sessions'
import { keys } from '@/lib/query/keys'

// Renames a Local project's label only: its folder, and the chats filed under
// it by path, stay put. Clearing the name goes back to the folder's name.
export function RenameProjectDialog({
  project,
  onClose,
}: {
  project: Pick<Project, 'name' | 'path'>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(project.name)
  const rename = useMutation({
    mutationFn: () => renameProject(project.path, name),
    onSuccess: (projects) => {
      queryClient.setQueryData(keys.projects, projects)
      onClose()
    },
  })
  const save = () => {
    if (!rename.isPending) rename.mutate()
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Rename project"
      size="sm"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          {rename.error ? (
            <p role="alert" className="mr-auto truncate text-[12px] text-danger">
              {rename.error.message}
            </p>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={rename.isPending} onClick={save}>
            {rename.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      }
    >
      <Input
        autoFocus
        aria-label="Project name"
        value={name}
        placeholder="Folder name"
        onChange={(event) => setName(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          save()
        }}
      />
      <p className="mt-2 truncate text-left font-mono text-[11px] text-ink-3 [direction:rtl]" title={project.path}>
        <bdi>{project.path}</bdi>
      </p>
    </Modal>
  )
}
