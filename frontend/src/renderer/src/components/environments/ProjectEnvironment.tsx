import { useQuery } from '@tanstack/react-query'
import type { SelectOption } from '@/components/ui/Select'
import { environmentsQuery } from '@/lib/api/cloudEnvironments'
import type { ProjectVisibility } from '@/lib/api/projects'
import { DEFAULT_ENVIRONMENT_NAME, environmentFitsThread, environmentSummary, startableEnvironments } from '@/lib/cloudEnvironments'
import { useCloudSession } from '@/lib/cloudSession'

// The environment a Project's new chats start in: Default when the ID is empty,
// which is also where a choice lands once it stops fitting the Project's access.
export function useProjectEnvironment(visibility: ProjectVisibility, chosen = '', spaceId?: string) {
  const available = useCloudSession().capabilities.cloud_environments === true
  const environments = useQuery({ ...environmentsQuery, enabled: available })
  const fitting = (access: ProjectVisibility) =>
    startableEnvironments(environments.data ?? []).filter((environment) =>
      environmentFitsThread(environment, spaceId) && (environment.visibility !== 'only_me' || access === 'private'),
    )
  const options: SelectOption[] = [
    { value: '', label: DEFAULT_ENVIRONMENT_NAME, description: 'Each chat picks its own repositories' },
    ...fitting(visibility).map((environment) => ({ value: environment.id, label: environment.name, description: environmentSummary(environment) })),
  ]
  return {
    // The environment to keep under an access level; unknown until the list loads.
    forAccess: (access: ProjectVisibility) =>
      !environments.isSuccess || fitting(access).some((environment) => environment.id === chosen) ? chosen : '',
    field: available ? { value: options.some((option) => option.value === chosen) ? chosen : '', options } : undefined,
  }
}
