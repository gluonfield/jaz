import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/ui/toast'
import { deleteProject, updateProject, type Project, type ProjectInput } from '@/lib/api/projects'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'

export function useUpdateProject() {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ProjectInput }) => updateProject(id, input),
    onSuccess: (saved) => {
      queryClient.setQueryData<Project[]>(keys.projectList, (list) =>
        list?.flatMap((project) => (project.id !== saved.id ? [project] : saved.archived ? [] : [{ ...project, ...saved }])))
      void queryClient.invalidateQueries({ queryKey: keys.projectList })
      void queryClient.invalidateQueries({ queryKey: keys.project(saved.id) })
    },
    onError: (error) => toast(error.message, 'danger'),
  })
}

export function useDeleteProject(onDeleted: () => void) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (project: Project) => deleteProject(project.id),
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
