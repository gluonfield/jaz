import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { ProjectCard } from '@/components/projects/ProjectCard'
import { ProjectModal } from '@/components/projects/ProjectModal'
import { orderProjects } from '@/components/sidebar/sidebarSessionModel'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { DashedCta } from '@/components/ui/DashedCta'
import { DisclosureTrigger } from '@/components/ui/DisclosureTrigger'
import { EmptyState } from '@/components/ui/EmptyState'
import { SearchField } from '@/components/ui/SearchField'
import { Skeleton } from '@/components/ui/Skeleton'
import { archivedProjectsQuery, projectsQuery, type Project } from '@/lib/api/projects'
import { useIsCloudViewer } from '@/lib/cloudSession'
import { useProjectOrder } from '@/lib/projectOrder'

export const Route = createFileRoute('/projects/')({
  component: ProjectsPage,
})

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">{children}</div>
}

function ProjectsPage() {
  const navigate = useNavigate()
  const isViewer = useIsCloudViewer()
  const projects = useQuery(projectsQuery)
  const archivedProjects = useQuery(archivedProjectsQuery).data ?? []
  const [order] = useProjectOrder()
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [showArchived, setShowArchived] = useState(false)

  const needle = search.trim().toLowerCase()
  const matches = (project: Project) =>
    !needle || project.name.toLowerCase().includes(needle) || project.description.toLowerCase().includes(needle)
  const active = orderProjects(projects.data ?? [], order).filter(matches)
  const archived = archivedProjects.filter(matches)
  const hasProjects = Boolean(projects.data?.length || archivedProjects.length)
  const archivedOpen = showArchived || Boolean(needle)

  return (
    <div className="mx-auto flex w-full max-w-[1120px] flex-col px-8 pb-12 pt-10 max-sm:px-4 max-sm:pt-6">
      <header className="flex items-center justify-between gap-3 max-sm:flex-wrap">
        <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-ink">Projects</h1>
        <div className="flex min-w-0 items-center gap-2">
          {hasProjects ? (
            <div className="w-56 min-w-0">
              <SearchField value={search} onChange={setSearch} placeholder="Search projects…" className="h-9" />
            </div>
          ) : null}
          {!isViewer ? (
            <Button variant="primary" size="lg" onClick={() => setCreating(true)}>
              <Plus size={15} />
              New project
            </Button>
          ) : null}
        </div>
      </header>

      <div className="mt-7">
        {projects.isPending ? (
          <Grid>
            {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-[128px] rounded-[14px]" />)}
          </Grid>
        ) : projects.isError ? (
          <EmptyState title="Could not load projects">
            <Button className="mt-2" variant="primary" onClick={() => void projects.refetch()}>Try again</Button>
          </EmptyState>
        ) : !hasProjects ? (
          isViewer ? (
            <EmptyState title="No projects yet" />
          ) : (
            <DashedCta
              onClick={() => setCreating(true)}
              title="Create your first project"
              subtitle="A project keeps related chats together with their files, instructions and memory."
            />
          )
        ) : active.length + archived.length === 0 ? (
          <EmptyState title="No matches">Try a different search.</EmptyState>
        ) : (
          <>
            <Grid>
              {active.map((project) => <ProjectCard key={project.id} project={project} />)}
            </Grid>
            {archived.length ? (
              <div className={active.length ? 'mt-6' : undefined}>
                <DisclosureTrigger label="Archived" open={archivedOpen} onClick={() => setShowArchived(!archivedOpen)} />
                <Collapse open={archivedOpen}>
                  <div className="pt-2">
                    <Grid>
                      {archived.map((project) => <ProjectCard key={project.id} project={project} />)}
                    </Grid>
                  </div>
                </Collapse>
              </div>
            ) : null}
          </>
        )}
      </div>

      {creating ? (
        <ProjectModal
          onClose={() => setCreating(false)}
          onCreated={(created) => void navigate({ to: '/spaces/$spaceId', params: { spaceId: created.id } })}
        />
      ) : null}
    </div>
  )
}
