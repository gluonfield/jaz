import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { AppWindow, ArrowUpRight, FileText, LoaderCircle } from 'lucide-react'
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
    <div className="flex w-full max-w-[var(--prose-max)] flex-wrap items-center gap-3 py-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink/[0.055] text-ink-2">{icon}</span>
      <div className="min-w-0 grow basis-40">
        <p className="truncate text-sm font-medium text-ink" title={title}>{title}</p>
        <p className="mt-0.5 truncate text-xs text-ink-2" title={noteTitle}>{note}</p>
      </div>
      {children ? <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{children}</div> : null}
    </div>
  )
}

const kindIcon = (kind: BundleKind) =>
  kind === 'document' ? <FileText size={19} aria-hidden /> : <AppWindow size={19} aria-hidden />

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
        <Button variant="soft" size="sm" onClick={() => panel.openPublishedApp(app)}>
          Open <ArrowUpRight size={14} aria-hidden />
        </Button>
      ) : (
        <Link
          to="/apps/$appId"
          params={{ appId: app.id }}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-ink/[0.06] px-2.5 text-xs font-medium text-ink transition-colors hover:bg-ink/10"
        >
          Open <ArrowUpRight size={14} aria-hidden />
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
          variant="soft"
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
