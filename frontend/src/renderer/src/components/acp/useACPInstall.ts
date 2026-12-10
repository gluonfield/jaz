import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/ui/toast'
import { prepareACPAgent } from '@/lib/api/settings'
import { keys } from '@/lib/query/keys'

const mutationKey = ['prepare-acp-agent'] as const

export function useACPInstall() {
  const queryClient = useQueryClient()
  const toast = useToast()
  const prepare = useMutation({
    mutationKey,
    mutationFn: prepareACPAgent,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: keys.agentSettings })
      queryClient.invalidateQueries({ queryKey: keys.acpAgents })
      queryClient.invalidateQueries({ queryKey: keys.onboarding })
    },
    onError: (error: Error) => toast(`Couldn't install agent: ${error.message}`, 'danger'),
  })
  const pending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: ({ state }) => typeof state.variables === 'string' ? state.variables : '',
  })
  return { pending, install: prepare.mutate }
}
