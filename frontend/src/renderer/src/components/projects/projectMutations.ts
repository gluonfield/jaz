import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useToast } from '@/components/ui/toast'
import { machineBridgeQueryKey } from '@/lib/api/machineBridge'
import { deleteProject, updateProject, type EditedProject, type Project, type ProjectInput } from '@/lib/api/projects'
import { projectSettingsInput } from '@/lib/projectSettings'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'

// A project's saves run one after another, so the last edit is the one kept.
export function useUpdateProject(id: string) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (input: ProjectInput) => updateProject(id, input),
    scope: { id: `project:${id}` },
    onSuccess: (saved, input) => {
      queryClient.setQueryData<Project[]>(keys.projectList, (list) =>
        list?.flatMap((project) => (project.id !== saved.id ? [project] : saved.archived ? [] : [{ ...project, ...saved }])))
      queryClient.setQueryData<Project>(keys.project(saved.id), (project) => ({ ...project, ...saved }))
      void queryClient.invalidateQueries({ queryKey: keys.projectList })
      void queryClient.invalidateQueries({ queryKey: keys.project(saved.id) })
      if (input.local_folders) void queryClient.invalidateQueries({ queryKey: machineBridgeQueryKey })
    },
    onError: (error) => toast(error.message, 'danger'),
  })
}

// Settings edited on the project page: each change saves alone and shows at
// once, and a save that fails puts the saved value back.
export function useProjectSettings(id: string, project: Project | undefined) {
  const update = useUpdateProject(id)
  const [unsaved, setUnsaved] = useState<Partial<EditedProject>>({})
  const saving = useRef(0)
  const shown: EditedProject | undefined = project && { ...project, ...unsaved }
  return {
    project: shown,
    // `show` is how the change reads on the page when the input alone does not say.
    save: (draft: ProjectInput, show: Partial<EditedProject> = {}) => {
      const input = projectSettingsInput(draft, shown)
      if (!Object.keys(input).length) return
      const { member_user_ids: _ids, ...fields } = input
      saving.current += 1
      setUnsaved((current) => ({ ...current, ...fields, ...show }))
      void update.mutateAsync(input).catch(() => undefined).finally(() => {
        saving.current -= 1
        if (!saving.current) setUnsaved({})
      })
    },
  }
}

export type DeletedProject = Pick<Project, 'id' | 'name'>

export function useDeleteProject(onDeleted: () => void) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (project: DeletedProject) => deleteProject(project.id),
    onSuccess: (_, project) => {
      queryClient.setQueryData<Project[]>(keys.projectList, (list) => list?.filter((item) => item.id !== project.id))
      queryClient.removeQueries({ queryKey: keys.project(project.id) })
      void queryClient.invalidateQueries({ queryKey: keys.projectList })
      invalidateSessionLists(queryClient)
      toast(`Deleted ${project.name}`)
      onDeleted()
    },
  })
}
