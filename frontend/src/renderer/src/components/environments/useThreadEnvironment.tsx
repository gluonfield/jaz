import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { EnvironmentsModal } from '@/components/environments/EnvironmentsModal'
import { useEnvironmentSetup } from '@/components/environments/useEnvironmentSetup'
import type { EnvironmentChoices } from '@/components/home/ExecutionLocationPicker'
import { environmentsQuery } from '@/lib/api/cloudEnvironments'
import type { CloudSpace } from '@/lib/api/cloudSpaces'
import { resolveThreadEnvironment, startableEnvironments } from '@/lib/cloudEnvironments'

// The environment a new Cloud thread will start in, with the Work in picker's
// choices for changing it. `choices` is absent where environments are not offered.
export function useThreadEnvironment(available: boolean, chosenId: string | undefined, space?: CloudSpace) {
  const environments = useQuery({ ...environmentsQuery, enabled: available }).data ?? []
  const setup = useEnvironmentSetup()
  const [managing, setManaging] = useState(false)
  const environment = resolveThreadEnvironment(environments, chosenId, space)
  const choices: EnvironmentChoices | undefined = available ? {
    items: startableEnvironments(environments),
    current: environment,
    space,
    onCreate: () => setup.mutate(undefined),
    onManage: () => setManaging(true),
  } : undefined
  return {
    environment,
    choices,
    modal: managing ? <EnvironmentsModal onClose={() => setManaging(false)} /> : null,
  }
}
