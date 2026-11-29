import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useNewThreadControls } from '@/components/session/useNewThreadControls'
import { useToast } from '@/components/ui/toast'
import { createEnvironment, openEnvironmentSetup } from '@/lib/api/cloudEnvironments'
import { useCloudCatalogScope } from '@/lib/cloudSession'
import { invalidateSessionLists } from '@/lib/query/invalidate'
import { keys } from '@/lib/query/keys'

// Opens an environment's setup thread, where its editor sits beside the setup
// agent. Called with no ID it creates the environment first. The agent runs on
// the model the new-thread composer would use for a Cloud thread.
export function useEnvironmentSetup() {
  const controls = useNewThreadControls('cloud')
  const { workspaceID } = useCloudCatalogScope()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: async (environmentId?: string) => {
      const id = environmentId ?? (await createEnvironment(workspaceID)).id
      const { model_profile_id, model, reasoning_effort } = controls.sessionConfig({ directory: '', worktree: false })
      return openEnvironmentSetup(workspaceID, id, { model_profile_id, model, reasoning_effort })
    },
    onSuccess: (thread) => {
      void queryClient.invalidateQueries({ queryKey: keys.cloudEnvironments })
      invalidateSessionLists(queryClient, { session: thread.id })
      void navigate({ to: '/sessions/$sessionId', params: { sessionId: thread.id } })
    },
    onError: (error) => toast(`Couldn't open environment setup: ${error.message}`, 'danger'),
  })
}
