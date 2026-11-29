import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Select, type SelectOption } from '@/components/ui/Select'
import { environmentsQuery } from '@/lib/api/cloudEnvironments'
import type { SpaceVisibility } from '@/lib/api/cloudSpaces'
import { DEFAULT_ENVIRONMENT_NAME, environmentFitsSpace, startableEnvironments } from '@/lib/cloudEnvironments'
import { useCloudSession } from '@/lib/cloudSession'

// The environment a Project's new chats start in. `id` is empty for Default,
// which is also where a choice lands once it stops fitting the Project's access.
export function useProjectEnvironment(visibility: SpaceVisibility, saved = '') {
  const available = useCloudSession().capabilities.cloud_environments === true
  const environments = useQuery({ ...environmentsQuery, enabled: available })
  const [chosen, setChosen] = useState(saved)
  const options: SelectOption[] = [
    { value: '', label: DEFAULT_ENVIRONMENT_NAME },
    ...startableEnvironments(environments.data ?? [])
      .filter((environment) => environmentFitsSpace(environment, { visibility }))
      .map(({ id, name }) => ({ value: id, label: name })),
  ]
  const id = options.some((option) => option.value === chosen) ? chosen : ''
  return {
    id,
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
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-[12px] font-medium text-ink-2">Environment</span>
        <Select aria-label="Project environment" value={value} options={options} disabled={disabled} onChange={onChange} />
      </div>
      {value ? (
        <p className="mt-1.5 text-[12px] text-ink-3">New chats in this project start in this environment, with its repositories.</p>
      ) : null}
    </div>
  )
}
