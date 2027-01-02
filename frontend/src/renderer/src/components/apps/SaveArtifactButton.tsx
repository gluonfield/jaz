import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bookmark } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast'
import { patchApp } from '@/lib/api/apps'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'

export function SaveArtifactButton({ appId, saved, canEdit, compact }: {
  appId: string
  saved?: boolean
  canEdit?: boolean
  compact?: boolean
}) {
  const client = useQueryClient()
  const toast = useToast()
  const viewer = useIsCloudViewer()
  const save = useMutation({
    mutationFn: () => patchApp(appId, { in_library: true }),
    onSuccess: (app) => {
      client.setQueryData(keys.appDetail(appId), app)
      void client.invalidateQueries({ queryKey: keys.appLists })
    },
    onError: (error) => toast(error.message, 'danger'),
  })

  if (saved) {
    return <span className="inline-flex h-7 items-center gap-1.5 px-2.5 text-xs text-ink-3" title="Saved to Artifacts">
      <Bookmark size={14} fill="currentColor" aria-hidden />
      Saved
    </span>
  }
  if (viewer || canEdit === false) return null
  return <Button size="sm" variant={compact ? 'ghost' : 'soft'} disabled={save.isPending} onClick={() => save.mutate()} aria-label="Save to Artifacts">
    <Bookmark size={14} aria-hidden />
    {save.isPending ? 'Saving…' : compact ? 'Save' : 'Save to Artifacts'}
  </Button>
}
