import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ProjectCoordinator } from '@/components/projects/ProjectCoordinator'
import { ProjectOverviewTabs } from '@/components/projects/ProjectOverviewTabs'
import { StatusCanvasFrame } from '@/components/projects/StatusCanvasFrame'
import { HorizontalResizeHandle } from '@/components/ui/HorizontalResizeHandle'
import { SkeletonRows } from '@/components/ui/Skeleton'
import type { Project } from '@/lib/api/projects'
import { useProjectOverview } from '@/lib/hooks/useProjectOverview'
import { threadProgress } from '@/lib/projectOverview'

const OPEN_KEY = 'jaz.project.panel.open'
const WIDTH_KEY = 'jaz.project.panel.width'
const DEFAULT_WIDTH = 400
const MIN_WIDTH = 320

// useProjectPanelLayout keeps whether the panel shows and how wide it is
// across projects and restarts.
export function useProjectPanelLayout() {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'false')
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH)
  const [resizing, setResizing] = useState(false)
  useEffect(() => localStorage.setItem(OPEN_KEY, String(open)), [open])
  useEffect(() => {
    if (!resizing) localStorage.setItem(WIDTH_KEY, String(width))
  }, [resizing, width])
  return { open, toggle: () => setOpen((value) => !value), width, setWidth, setResizing }
}

export function ProjectPanelAside({ project, layout }: { project: Project; layout: ReturnType<typeof useProjectPanelLayout> }) {
  const maxWidth = Math.max(MIN_WIDTH, Math.min(720, Math.round(window.innerWidth * 0.55)))
  const width = Math.min(Math.max(layout.width, MIN_WIDTH), maxWidth)
  return (
    <aside aria-label="Project overview" style={{ width }} className="relative h-full shrink-0 border-l border-border/70">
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
      <ProjectPanel project={project} />
    </aside>
  )
}

// useShown reports whether an element is on screen in a visible window.
function useShown(ref: RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(true)
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting))
    observer.observe(node)
    const onVisibility = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ref])
  return inView && visible
}

// The live right-hand panel of a project: who runs it, the status canvas its
// coordinator writes, and the work under way.
function ProjectPanel({ project }: { project: Project }) {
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
        <ProjectOverviewTabs overview={data} canEditMemory={project.role !== 'viewer'} />
      ) : overview.error ? (
        <p role="alert" className="text-[12.5px] text-danger">{overview.error.message}</p>
      ) : (
        <SkeletonRows count={4} />
      )}
    </div>
  )
}
