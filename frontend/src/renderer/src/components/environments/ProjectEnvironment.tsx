import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { SelectOption } from '@/components/ui/Select'
import { environmentsQuery } from '@/lib/api/cloudEnvironments'
import type { ProjectVisibility } from '@/lib/api/projects'
import { DEFAULT_ENVIRONMENT_NAME, environmentFitsSpace, environmentSummary, startableEnvironments } from '@/lib/cloudEnvironments'
import { useCloudSession } from '@/lib/cloudSession'

// The environment a Project's new chats start in: Default when the ID is empty,
// which is also where a choice lands once it stops fitting the Project's access.
export function useProjectEnvironment(visibility: ProjectVisibility, saved = '', spaceId?: string) {
  const [originalVisibility] = useState(visibility)
  const available = useCloudSession().capabilities.cloud_environments === true
  const environments = useQuery({ ...environmentsQuery, enabled: available })
  const [chosen, setChosen] = useState(saved)
  const options: SelectOption[] = [
    { value: '', label: DEFAULT_ENVIRONMENT_NAME, description: 'Each chat picks its own repositories' },
    ...startableEnvironments(environments.data ?? [])
      .filter((environment) => environmentFitsSpace(environment, { visibility, id: spaceId }))
      .map((environment) => ({ value: environment.id, label: environment.name, description: environmentSummary(environment) })),
  ]
  const id = options.some((option) => option.value === chosen) ? chosen : ''
  return {
    input: available && environments.isSuccess && id !== saved && (chosen !== saved || visibility !== originalVisibility)
      ? { default_environment_id: id }
      : {},
    field: available ? { value: id, options, onChange: setChosen } : undefined,
  }
}
