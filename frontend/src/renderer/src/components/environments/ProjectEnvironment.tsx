import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Select, type SelectOption } from '@/components/ui/Select'
import { environmentsQuery } from '@/lib/api/cloudEnvironments'
import type { SpaceVisibility } from '@/lib/api/cloudSpaces'
import { DEFAULT_ENVIRONMENT_NAME, environmentFitsSpace, environmentSummary, startableEnvironments } from '@/lib/cloudEnvironments'
import { useCloudSession } from '@/lib/cloudSession'

// The environment a Project's new chats start in: Default when the ID is empty,
// which is also where a choice lands once it stops fitting the Project's access.
export function useProjectEnvironment(visibility: SpaceVisibility, saved = '') {
  const available = useCloudSession().capabilities.cloud_environments === true
  const environments = useQuery({ ...environmentsQuery, enabled: available })
  const [chosen, setChosen] = useState(saved)
  const options: SelectOption[] = [
    { value: '', label: DEFAULT_ENVIRONMENT_NAME, description: 'Each chat picks its own repositories' },
    ...startableEnvironments(environments.data ?? [])
      .filter((environment) => environmentFitsSpace(environment, { visibility }))
      .map((environment) => ({ value: environment.id, label: environment.name, description: environmentSummary(environment) })),
  ]
  const id = options.some((option) => option.value === chosen) ? chosen : ''
  return {
    // Sent with the Project only once the list is known, so a saved choice is never cleared unseen.
    input: available && !environments.isPending ? { default_environment_id: id } : {},
    field: available ? { value: id, options, onChange: setChosen } : undefined,
  }
}

export function ProjectEnvironmentField({ value, options, disabled, onChange }: {
  value: string
  options: SelectOption[]
  disabled: boolean
  onChange: (id: string) => void
}) {
  return (
    <div>
      <span className="mb-2 block text-[13px] font-medium text-ink">Environment</span>
      <Select variant="field" aria-label="Environment" value={value} options={options} disabled={disabled} onChange={onChange} />
      <p className="mt-2 text-[12px] text-ink-3">The repositories and tools new chats in this project start with.</p>
    </div>
  )
}
