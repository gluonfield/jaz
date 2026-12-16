import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Pin } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AppPageHeader } from '@/components/apps/AppPageHeader'
import { AppRenderer } from '@/components/apps/AppRenderer'
import { useAppActions } from '@/components/apps/useAppActions'
import { DesktopAppButton, useDesktopApps } from '@/components/apps/useDesktopApps'
import { BoardPage } from '@/components/boards/BoardPage'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { IconButton } from '@/components/ui/IconButton'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { appDetailQuery, hasBundle, type BundledApp } from '@/lib/api/apps'
import { clientRuntime } from '@/lib/clientRuntime'
import { useCloudSession } from '@/lib/cloudSession'
import { desktopApps } from '@/lib/desktopApps'
import { keys } from '@/lib/query/keys'

export const Route = createFileRoute('/apps/$appId')({
  // ?add=1 opens a new board's tile picker on arrival.
  validateSearch: (search): { add?: boolean } => (search.add ? { add: true } : {}),
  component: AppDetailPage,
})

function AppDetailPage() {
  const { appId } = Route.useParams()
  const navigate = useNavigate()
  const detail = useQuery(appDetailQuery(appId))
  const app = detail.data

  if (detail.isPending) return null

  if (!app) {
    return (
      <EmptyState title="Artifact unavailable">
        <p>It may have been deleted, or you no longer have access.</p>
        {clientRuntime.windowKind === 'main' ? (
          <Button className="mt-4" variant="primary" onClick={() => void navigate({ to: '/apps' })}>
            Back to Artifacts
          </Button>
        ) : null}
      </EmptyState>
    )
  }

  return hasBundle(app) ? <PublishedAppPage app={app} /> : <BoardPage board={app} />
}

function PublishedAppPage({ app }: { app: BundledApp }) {
  const queryClient = useQueryClient()
  const cloud = useCloudSession()
  const isStandaloneWindow = clientRuntime.windowKind === 'app'
  const desktop = useDesktopApps()
  const appActions = useAppActions()

  const [alwaysOnTop, setAlwaysOnTop] = useState(false)
  const installed = desktop.records.get(app.id)

  // An installed app's permissions pause when the app changed since they were allowed.
  useEffect(() => {
    if (!desktopApps || !installed || !app.bundle_sha256 || app.bundle_sha256 === installed.latestBundleSha256) return
    void desktopApps
      .syncBundle(app.id, app.bundle_sha256, app.capabilities ?? [])
      .then((synced) => synced && queryClient.invalidateQueries({ queryKey: keys.desktopApps }))
      .catch(() => {})
  }, [app, installed, queryClient])

  useEffect(() => {
    if (isStandaloneWindow) document.title = app.title
  }, [isStandaloneWindow, app.title])

  const paused = Boolean(installed?.permissionsPaused || (installed?.permissions.length && app.bundle_sha256 !== installed.approvedBundleSha256))
  const canToggleTop = isStandaloneWindow && !paused && installed?.permissions.includes('always_on_top')

  const toggleTop = async () => {
    const next = !alwaysOnTop
    const ok = await clientRuntime.desktopApps?.setAlwaysOnTop(app.id, next)
    if (ok) setAlwaysOnTop(next)
  }

  const actions = [...appActions.menu(app), ...desktop.actions(app)]

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <AppPageHeader title={<h1 className="truncate">{app.title}</h1>}>
        {paused ? (
          <Button size="sm" onClick={() => desktop.review(app)}>
            <span className="size-1.5 rounded-full bg-running" aria-hidden />
            Review permissions
          </Button>
        ) : null}
        {canToggleTop ? (
          <IconButton size="sm" aria-label="Keep on top" title="Keep on top" aria-pressed={alwaysOnTop} onClick={() => void toggleTop()} className={alwaysOnTop ? 'bg-ink/15 text-ink' : ''}>
            <Pin size={14} />
          </IconButton>
        ) : null}
        {cloud.active ? <Button size="sm" onClick={() => appActions.share(app)}>Share</Button> : null}
        {isStandaloneWindow ? null : <DesktopAppButton desktop={desktop} app={app} variant="primary" />}
        {actions.length ? <ActionMenu label="More actions" actions={actions} /> : null}
      </AppPageHeader>

      <div className="flex min-h-0 flex-1 flex-col">
        <AppRenderer
          app={app}
          desktopPermissions={installed?.permissions}
          desktopPermissionsPaused={paused}
        />
      </div>

      {appActions.dialog}
      {desktop.dialog}
    </div>
  )
}
