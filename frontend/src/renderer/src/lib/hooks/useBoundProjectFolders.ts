import { useQuery } from '@tanstack/react-query'
import { projectFoldersQuery, projectsQuery } from '@/lib/api/projects'
import { useCloudCatalogScope } from '@/lib/cloudSession'

// Projects bound to a folder on this device, as the folders agents and mentions use.
export function useBoundProjectFolders(enabled = true) {
  const { workspaceID } = useCloudCatalogScope()
  const projects = useQuery({ ...projectsQuery, enabled })
  const folders = useQuery({ ...projectFoldersQuery(workspaceID), enabled })
  const bindings = folders.data
  return {
    data: projects.data && bindings
      ? projects.data.flatMap((project) => (bindings[project.id] ? [{ name: project.name, path: bindings[project.id] }] : []))
      : undefined,
    isPending: projects.isPending || folders.isPending,
    error: projects.error ?? folders.error,
  }
}
