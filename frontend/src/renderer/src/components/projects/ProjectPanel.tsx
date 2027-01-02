import { X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ProjectCoordinator } from '@/components/projects/ProjectCoordinator'
import { ProjectOverviewTabs } from '@/components/projects/ProjectOverviewTabs'
import { StatusCanvasFrame } from '@/components/projects/StatusCanvasFrame'
import { MediaFileView } from '@/components/session/MediaFileView'
import { Dialog } from '@/components/ui/Dialog'
import { IconButton } from '@/components/ui/IconButton'
import { HorizontalResizeHandle } from '@/components/ui/HorizontalResizeHandle'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { projectFileUrl, type Project } from '@/lib/api/projects'
import { useShown } from '@/lib/hooks/useShown'
import { useProjectOverview } from '@/lib/hooks/useProjectOverview'
import { threadProgress } from '@/lib/projectOverview'

const OPEN_KEY = 'jaz.project.panel.open'
const WIDTH_KEY = 'jaz.project.panel.width'
const DEFAULT_WIDTH = 400
const MIN_WIDTH = 320
const MIN_PROJECT_WIDTH = 400
const PANEL_GAP = 12

// useProjectPanelLayout keeps whether the panel shows and how wide it is
// across projects and restarts.
export function useProjectPanelLayout() {
  const [workspaceWidth, setWorkspaceWidth] = useState(0)
  const measureWorkspace = useCallback((workspace: HTMLDivElement | null) => {
    if (!workspace) return
    setWorkspaceWidth(workspace.clientWidth)
    const resize = new ResizeObserver(([entry]) => setWorkspaceWidth(entry.contentRect.width))
    resize.observe(workspace)
    return () => resize.disconnect()
  }, [])
  const [splitOpen, setSplitOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'false')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [preferredWidth, setPreferredWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH)
  const [media, setMedia] = useState<string>()
  const [resizing, setResizing] = useState(false)
  useEffect(() => localStorage.setItem(OPEN_KEY, String(splitOpen)), [splitOpen])
  useEffect(() => {
    if (!resizing) localStorage.setItem(WIDTH_KEY, String(preferredWidth))
  }, [resizing, preferredWidth])
  const maxWidth = Math.min(720, Math.floor(workspaceWidth) - MIN_PROJECT_WIDTH - PANEL_GAP)
  const overlay = maxWidth < MIN_WIDTH
  const overview = overlay ? dialogOpen : splitOpen
  const width = Math.max(MIN_WIDTH, Math.min(preferredWidth, maxWidth))
  const toggle = () => {
    if (media) setMedia(undefined)
    else if (overlay) setDialogOpen((value) => !value)
    else setSplitOpen((value) => !value)
  }
  const label = media ? 'Close media' : overview ? 'Hide overview' : 'Show overview'
  return { overview, visible: Boolean(media) || overview, label, toggle, width, maxWidth, setPreferredWidth, setResizing, media, setMedia, overlay, measureWorkspace }
}

function ProjectMedia({ projectId, path }: { projectId: string; path: string }) {
  const resolve = () => projectFileUrl(projectId, path)
  const [url, setUrl] = useState(resolve)
  const renew = () => {
    const next = resolve()
    if (next === url) return false
    setUrl(next)
    return true
  }
  return <MediaFileView visible path={path} url={url} renewExpired={renew} refetch={renew} />
}

export function ProjectPanelAside({ project, layout }: { project: Project; layout: ReturnType<typeof useProjectPanelLayout> }) {
  const { media, setMedia, overview, overlay, width, maxWidth } = layout
  if (!layout.visible) return null
  const label = media ? 'Media preview' : 'Project overview'
  const mediaContent = media ? (
    <>
      <header className="flex min-h-12 shrink-0 items-center gap-2 px-3">
        <span className="min-w-0 flex-1 truncate px-2 text-[13px]" title={media}>{media.split('/').at(-1)}</span>
        <IconButton aria-label="Close media" onClick={layout.toggle}><X size={15} /></IconButton>
      </header>
      <div className="min-h-0 flex-1">
        <ProjectMedia key={JSON.stringify([project.id, media])} projectId={project.id} path={media} />
      </div>
    </>
  ) : null
  const overviewContent = overview ? (
    <div hidden={Boolean(media)} className={`relative flex min-h-0 flex-1 flex-col ${overlay ? 'pt-9' : ''}`}>
      {overlay ? <IconButton aria-label="Close project overview" className="absolute top-1 right-1 size-10!" onClick={layout.toggle}><X size={16} /></IconButton> : null}
      <ProjectPanel project={project} onOpenMedia={setMedia} />
    </div>
  ) : null

  if (overlay) {
    return (
      <Dialog open onClose={layout.toggle} title={label} className="flex h-[calc(100dvh-3rem)] w-full max-w-lg flex-col overflow-hidden rounded-card bg-panel shadow-(--shadow-dialog) max-sm:h-[calc(100dvh-2rem)]">
        {mediaContent}
        {overviewContent}
      </Dialog>
    )
  }

  return (
    <aside aria-label={label} style={{ width }} className="relative mr-3 mb-3 flex shrink-0 flex-col rounded-[14px] bg-panel">
      <HorizontalResizeHandle
        label="Resize project panel"
        width={width}
        minWidth={MIN_WIDTH}
        maxWidth={maxWidth}
        onResizeStart={() => layout.setResizing(true)}
        onResize={layout.setPreferredWidth}
        onResizeEnd={() => layout.setResizing(false)}
        onReset={() => layout.setPreferredWidth(DEFAULT_WIDTH)}
      />
      {mediaContent}{overviewContent}
    </aside>
  )
}

// The live right-hand panel of a project: who runs it, the status canvas its
// coordinator writes, and the work under way.
function ProjectPanel({ project, onOpenMedia }: { project: Project; onOpenMedia: (path: string) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const shown = useShown(root)
  const overview = useProjectOverview(project.id)
  const data = overview.data
  const working = Boolean(data && (data.counts.working_threads > 0 || data.coordinator?.status === 'running' || data.routines.some((routine) => routine.running)))
  const shownProject = data?.project ?? project
  const progress = useMemo(() => threadProgress(data?.threads ?? []), [data?.threads])

  return (
    <div
      ref={root}
      data-project-panel
      data-motion={shown && working ? 'live' : 'paused'}
      className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5"
    >
      <ProjectCoordinator project={shownProject} coordinator={data?.coordinator} canEdit={project.role === 'admin'} />
      {data?.status_canvas?.html ? (
        <section aria-label="Project status" className="overflow-hidden rounded-card bg-surface ring-1 ring-border/70">
          <StatusCanvasFrame canvas={data.status_canvas} progress={progress} />
        </section>
      ) : null}
      {data ? (
        <ProjectOverviewTabs overview={data} onOpenMedia={onOpenMedia} canEditMemory={project.role !== 'viewer'} />
      ) : overview.error ? (
        <p role="alert" className="text-[12.5px] text-danger">{overview.error.message}</p>
      ) : (
        <SkeletonRows count={4} />
      )}
    </div>
  )
}
