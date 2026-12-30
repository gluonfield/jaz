import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AppRenderer } from '@/components/apps/AppRenderer'
import { SaveArtifactButton } from '@/components/apps/SaveArtifactButton'
import { useAppActions } from '@/components/apps/useAppActions'
import { DesktopAppButton, useDesktopApps } from '@/components/apps/useDesktopApps'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { appDetailQuery, hasBundle } from '@/lib/api/apps'
import { useCloudSession, useIsCloudViewer } from '@/lib/cloudSession'

export function PublishedAppPanel({ appId }: { appId: string }) {
  const detail = useQuery(appDetailQuery(appId))
  const actions = useAppActions()
  const desktop = useDesktopApps()
  const cloud = useCloudSession()
  const viewer = useIsCloudViewer()
  const navigate = useNavigate()
  if (detail.isPending) return null
  const app = detail.data
  if (!app || detail.isError) return <EmptyState title="Artifact unavailable">It may have been deleted, or you no longer have access.</EmptyState>

  const saved = app.in_library !== false
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="group" aria-label="Artifact actions" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1.5">
        <SaveArtifactButton appId={appId} saved={saved} canEdit={app.can_edit} />
        {cloud.active && <Button size="sm" onClick={() => actions.share(app)}>Share</Button>}
        {hasBundle(app) && <DesktopAppButton desktop={desktop} app={app} />}
        <Button size="sm" onClick={() => void navigate({ to: '/apps/$appId', params: { appId } })}>Open</Button>
        {!saved && !viewer && app.can_edit !== false && (
          <Button variant="danger" size="sm" disabled={actions.deleting} onClick={() => actions.confirmDelete(app)}>Delete</Button>
        )}
      </div>
      <div className="min-h-0 flex-1"><AppRenderer app={app} /></div>
      {actions.dialog}
      {desktop.dialog}
    </div>
  )
}
