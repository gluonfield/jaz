import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/ui/toast'
import { appDeleteWarning, appsQuery, deleteApp, saveApp, savedApp, type AppBundleInput, type JazApp } from '@/lib/api/apps'
import { keys } from '@/lib/query/keys'

export type AppBundle = Omit<AppBundleInput, 'source_thread_id' | 'source_key'>

// The app a thread saved from one of its documents or artifacts, with saving
// that source again and removing the app. One change to a source runs at a
// time, wherever it is shown, and stays pending until the library shows it.
export function useSavedApp(threadId: string | undefined, sourceKey: string, onSaved?: (app: JazApp) => void) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const { data: apps = [] } = useQuery(appsQuery({ scope: 'mine', sourceThreadId: threadId }))
  const mutationKey = [...keys.appsRoot, 'saved', threadId ?? '', sourceKey]
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.appsRoot })
  const save = useMutation({
    mutationKey,
    mutationFn: ({ bundle, saved }: { bundle: AppBundle; saved?: JazApp }) =>
      saveApp({ ...bundle, source_thread_id: threadId, source_key: sourceKey }, saved?.id),
    onSuccess: async (app, { saved }) => {
      await refresh()
      const unchanged = saved?.bundle_sha256 && saved.bundle_sha256 === app.bundle_sha256
      toast(!saved ? `Saved "${app.title}" to Artifacts` : unchanged ? `"${app.title}" is already up to date` : `Updated "${app.title}" in Artifacts`)
    },
    onError: (err) => toast(err.message, 'danger'),
  })
  const remove = useMutation({
    mutationKey,
    mutationFn: (saved: JazApp) => deleteApp(saved.id),
    onSuccess: async () => {
      await refresh()
      toast('Removed from Artifacts')
    },
    onError: (err) => toast(err.message, 'danger'),
  })
  // A server that does not record what an app was saved from still shows the app this control saved.
  const app = savedApp(apps, threadId, sourceKey) ?? apps.find((candidate) => candidate.id === save.data?.id)
  const idle = () => queryClient.isMutating({ mutationKey }) === 0
  return {
    app,
    pending: useIsMutating({ mutationKey }) > 0,
    save: (bundle: AppBundle) => {
      if (idle()) save.mutate({ bundle, saved: app }, { onSuccess: onSaved })
    },
    remove: () => {
      if (app && idle() && window.confirm(appDeleteWarning(app))) remove.mutate(app)
    },
  }
}
