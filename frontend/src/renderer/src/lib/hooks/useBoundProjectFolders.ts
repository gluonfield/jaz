import { useQuery } from '@tanstack/react-query'
import { projectsQuery } from '@/lib/api/projects'
import { useThisDeviceId } from '@/lib/hooks/useThisDevice'
import { isOnDevice } from '@/lib/projectFolders'

// Project folders on this device, as the folders agents and mentions use.
export function useBoundProjectFolders(enabled = true) {
  const device = useThisDeviceId(enabled)
  const projects = useQuery({ ...projectsQuery, enabled })
  return {
    data: projects.data && device
      ? projects.data.flatMap((project) => (project.local_folders ?? [])
          .filter((folder) => isOnDevice(folder, device))
          .map((folder) => ({ name: project.name, path: folder.path })))
      : undefined,
    isPending: projects.isPending,
    error: projects.error,
  }
}
