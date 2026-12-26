import { X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ProjectCoordinator } from '@/components/projects/ProjectCoordinator'
import { ProjectOverviewTabs } from '@/components/projects/ProjectOverviewTabs'
import { StatusCanvasFrame } from '@/components/projects/StatusCanvasFrame'
import { MediaFileView } from '@/components/session/MediaFileView'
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

// useProjectPanelLayout keeps whether the panel shows and how wide it is
// across projects and restarts.
export function useProjectPanelLayout(isMobile: boolean) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'false')
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH)
  const [video, setVideo] = useState<string>()
  const [resizing, setResizing] = useState(false)
  useEffect(() => localStorage.setItem(OPEN_KEY, String(open)), [open])
  useEffect(() => {
    if (!resizing) localStorage.setItem(WIDTH_KEY, String(width))
  }, [resizing, width])
  const toggle = () => video ? setVideo(undefined) : setOpen((value) => !value)
  const overview = open && !isMobile
  const label = video ? 'Close video' : overview ? 'Hide overview' : 'Show overview'
  return { overview, label, toggle, width, setWidth, setResizing, video, setVideo }
}

export function ProjectPanelAside({ project, layout }: { project: Project; layout: ReturnType<typeof useProjectPanelLayout> }) {
  const { video, setVideo, overview } = layout
  if (!video && !overview) return null
  const maxWidth = Math.max(MIN_WIDTH, Math.min(720, Math.round(window.innerWidth * 0.55)))
  const width = Math.min(Math.max(layout.width, MIN_WIDTH), maxWidth)
  return (
    <aside aria-label={video ? 'Video preview' : 'Project overview'} style={{ width }} className="relative h-full shrink-0 border-l border-border/70 max-sm:fixed max-sm:inset-0 max-sm:z-shell max-sm:w-full! max-sm:bg-bg">
      <HorizontalResizeHandle
        label="Resize project panel"
        width={width}
        minWidth={MIN_WIDTH}
        maxWidth={maxWidth}
        onResizeStart={() => layout.setResizing(true)}
        onResize={layout.setWidth}
        onResizeEnd={() => layout.setResizing(false)}
        onReset={() => layout.setWidth(DEFAULT_WIDTH)}
      />
      {video ? (
        <div className="flex h-full flex-col">
          <header className="flex items-center gap-2 border-b border-border p-2">
            <span className="min-w-0 flex-1 truncate px-2 text-[13px]" title={video}>{video.split('/').at(-1)}</span>
            <IconButton aria-label="Close video" onClick={layout.toggle}><X size={15} /></IconButton>
          </header>
          <div className="min-h-0 flex-1">
            <MediaFileView key={video} kind="video" visible path={video} source={() => projectFileUrl(project.id, video)} />
          </div>
        </div>
      ) : null}
      {overview ? <div hidden={Boolean(video)} className="h-full">
        <ProjectPanel project={project} onOpenVideo={setVideo} />
      </div> : null}
    </aside>
  )
}

// The live right-hand panel of a project: who runs it, the status canvas its
// coordinator writes, and the work under way.
function ProjectPanel({ project, onOpenVideo }: { project: Project; onOpenVideo: (path: string) => void }) {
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
      className="flex h-full flex-col gap-5 overflow-y-auto px-4 py-5"
    >
      <ProjectCoordinator project={shownProject} coordinator={data?.coordinator} canEdit={project.role === 'admin'} />
      {data?.status_canvas?.html ? (
        <section aria-label="Project status" className="overflow-hidden rounded-card bg-surface ring-1 ring-border/70">
          <StatusCanvasFrame canvas={data.status_canvas} progress={progress} />
        </section>
      ) : null}
      {data ? (
        <ProjectOverviewTabs overview={data} onOpenVideo={onOpenVideo} canEditMemory={project.role !== 'viewer'} />
      ) : overview.error ? (
        <p role="alert" className="text-[12.5px] text-danger">{overview.error.message}</p>
      ) : (
        <SkeletonRows count={4} />
      )}
    </div>
  )
}
