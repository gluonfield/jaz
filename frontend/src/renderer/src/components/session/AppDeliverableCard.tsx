import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { AppWindow, FileText, LoaderCircle } from 'lucide-react'
import { memo, use, useState, type ReactNode } from 'react'
import { AppApprovalModal } from '@/components/apps/AppApprovalModal'
import { SaveArtifactButton } from '@/components/apps/SaveArtifactButton'
import { DesktopAppButton, useDesktopApps } from '@/components/apps/useDesktopApps'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { Button } from '@/components/ui/Button'
import { appDetailQuery, elevatedCapabilities, saveAppDraft, type BundleKind, type PendingAppDraft } from '@/lib/api/apps'
import { ArtifactPanelContext } from '@/lib/artifactPanel'
import { installFolder } from '@/lib/desktopApps'
import { keys } from '@/lib/query/keys'
import type { PublishedAppRef } from '@/lib/sidePanelTabs'
import { isAppDraftExpired, type AppDeliverable } from '@/lib/appTool'

function Card({ icon, title, note, noteTitle, children }: { icon: ReactNode; title: string; note: string; noteTitle?: string; children?: ReactNode }) {
  return (
    <div className="flex w-full max-w-[var(--prose-max)] flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-border bg-surface px-3.5 py-3">
      <span className="shrink-0 text-ink-3">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-ink">{title}</p>
        <p className="truncate text-[12px] text-ink-3" title={noteTitle}>{note}</p>
      </div>
      {children ? <div className="flex shrink-0 items-center gap-1.5">{children}</div> : null}
    </div>
  )
}

const kindIcon = (kind: BundleKind) =>
  kind === 'document' ? <FileText size={16} aria-hidden /> : <AppWindow size={16} aria-hidden />

function DeliveredApp({ app }: { app: PublishedAppRef & { kind: BundleKind; in_library?: boolean } }) {
  const detail = useQuery(appDetailQuery(app.id))
  const saved = (detail.data?.in_library ?? app.in_library) !== false
  const unavailable = detail.isError && !detail.data
  const panel = use(ArtifactPanelContext)
  const desktop = useDesktopApps()
  const launcher = desktop.records.get(app.id)?.launcherPath
  return (
    <Card
      icon={kindIcon(app.kind)}
      title={app.title}
      note={unavailable ? 'Artifact unavailable' : launcher ? `Installed in ${installFolder(launcher)}` : saved ? 'Saved to your Artifacts' : 'Thread artifact'}
      noteTitle={launcher}
    >
      {!unavailable && !saved && <SaveArtifactButton compact appId={app.id} canEdit={detail.data?.can_edit} />}
      {!unavailable && <DesktopAppButton desktop={desktop} app={app.id} />}
      {!unavailable && (panel ? (
        <Button variant="primary" size="sm" onClick={() => panel.openPublishedApp(app)}>
          Open
        </Button>
      ) : (
        <Link
          to="/apps/$appId"
          params={{ appId: app.id }}
          className="inline-flex h-7 shrink-0 items-center rounded-full bg-primary px-2.5 text-[12px] font-medium text-on-primary transition-colors hover:bg-primary-strong"
        >
          Open
        </Link>
      ))}
      {launcher ? <ActionMenu label="Installed app actions" actions={desktop.actions(app.id)} /> : null}
      {desktop.dialog}
    </Card>
  )
}

function PendingApp({ draft }: { draft: PendingAppDraft }) {
  const queryClient = useQueryClient()
  const [reviewing, setReviewing] = useState(false)
  const save = useMutation({
    mutationFn: () => saveAppDraft(draft),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.appsRoot })
      setReviewing(false)
    },
  })
  if (save.data) return <DeliveredApp app={save.data} />
  if (isAppDraftExpired(draft.expires_at)) {
    return <Card icon={kindIcon(draft.kind)} title={draft.title} note="Approval expired. Ask for the artifact again." />
  }
  const needsApproval = elevatedCapabilities(draft.capabilities).length > 0
  const error = save.isError ? (save.error as Error).message : undefined
  return (
    <>
      <Card
        icon={kindIcon(draft.kind)}
        title={draft.title}
        note={(!reviewing && error) || (needsApproval ? 'Needs your approval to open' : 'Ready to open')}
      >
        <Button
          variant="primary"
          size="sm"
          disabled={save.isPending}
          onClick={() => (needsApproval ? setReviewing(true) : save.mutate())}
        >
          {needsApproval ? 'Review permissions' : save.isPending ? 'Saving…' : 'Open artifact'}
        </Button>
      </Card>
      {reviewing ? (
        <AppApprovalModal
          draft={draft}
          saving={save.isPending}
          error={error}
          onApprove={() => save.mutate()}
          onClose={() => setReviewing(false)}
        />
      ) : null}
    </>
  )
}

export const AppDeliverableCard = memo(function AppDeliverableCard({ result }: { result: AppDeliverable }) {
  if (result === 'saving') {
    return <Card icon={<LoaderCircle size={16} className="animate-spin text-running" aria-hidden />} title="Saving artifact…" note="It will appear here in a moment." />
  }
  return 'app' in result ? <DeliveredApp app={result.app} /> : <PendingApp draft={result.draft} />
})
