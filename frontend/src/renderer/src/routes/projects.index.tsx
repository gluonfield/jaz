import { useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { ProjectActions } from '@/components/projects/ProjectActions'
import { ProjectIcon } from '@/components/projects/ProjectIcon'
import { ProjectModal } from '@/components/projects/ProjectModal'
import { orderProjects } from '@/components/sidebar/sidebarSessionModel'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { DashedCta } from '@/components/ui/DashedCta'
import { DisclosureTrigger } from '@/components/ui/DisclosureTrigger'
import { EmptyState } from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { archivedProjectsQuery, projectsQuery, type Project } from '@/lib/api/projects'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { hasTime, relativeTime } from '@/lib/format/time'
import { useContextMenuTrigger } from '@/lib/hooks/useContextMenuTrigger'
import { useProjectOrder } from '@/lib/projectOrder'

export const Route = createFileRoute('/projects/')({
  component: ProjectsPage,
})

function ProjectsPage() {
  const navigate = useNavigate()
  const isViewer = useIsCloudViewer()
  const projects = useQuery(projectsQuery)
  const archived = useQuery(archivedProjectsQuery).data ?? []
  const [order] = useProjectOrder()
  const [creating, setCreating] = useState(false)
  const [showArchived, setShowArchived] = useState(false)

  return (
    <div className="mx-auto max-w-[820px] px-10 pb-16 pt-6 max-sm:px-4">
      <header className="flex items-center justify-between pb-6">
        <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-ink">Projects</h1>
        {!isViewer ? (
          <Button variant="primary" size="lg" onClick={() => setCreating(true)}>
            <Plus size={15} />
            New project
          </Button>
        ) : null}
      </header>

      {projects.isPending ? (
        <SkeletonRows count={5} />
      ) : projects.isError ? (
        <EmptyState title="Couldn't load projects">
          <p>{projects.error.message}</p>
        </EmptyState>
      ) : projects.data.length === 0 && archived.length === 0 ? (
        isViewer ? (
          <EmptyState title="No projects yet" />
        ) : (
          <DashedCta
            onClick={() => setCreating(true)}
            title="Create your first project"
            subtitle="A project keeps related chats together with their files, instructions and memory."
          />
        )
      ) : (
        <>
          <div className="-mx-3">
            {orderProjects(projects.data, order).map((project) => <ProjectRow key={project.id} project={project} />)}
          </div>
          {archived.length ? (
            <div className="mt-3">
              <DisclosureTrigger label="Archived" open={showArchived} onClick={() => setShowArchived(!showArchived)} />
              <Collapse open={showArchived} className="-mx-3">
                {archived.map((project) => <ProjectRow key={project.id} project={project} />)}
              </Collapse>
            </div>
          ) : null}
        </>
      )}

      {creating ? (
        <ProjectModal
          onClose={() => setCreating(false)}
          onCreated={(created) => void navigate({ to: '/spaces/$spaceId', params: { spaceId: created.id } })}
        />
      ) : null}
    </div>
  )
}

function ProjectRow({ project }: { project: Project }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const menuTriggers = useContextMenuTrigger(setMenu)
  return (
    <>
      <Link
        to="/spaces/$spaceId"
        params={{ spaceId: project.id }}
        {...menuTriggers}
        className={`flex items-center gap-3 rounded-card px-3 py-2.5 transition-colors duration-150 [-webkit-touch-callout:none] ${menu ? 'bg-surface' : 'hover:bg-surface'}`}
      >
        <ProjectIcon project={project} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-ink">{project.name}</span>
          {project.description ? <span className="mt-0.5 block truncate text-[12.5px] text-ink-3">{project.description}</span> : null}
        </span>
        {hasTime(project.updated_at) ? (
          <span className="shrink-0 text-[12px] tabular-nums text-ink-3">{relativeTime(project.updated_at)}</span>
        ) : null}
      </Link>
      <ProjectActions project={project} point={menu} onClose={() => setMenu(null)} />
    </>
  )
}
