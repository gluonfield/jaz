import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { ACCESS } from '@/components/cloud/access'
import { useProjectActions } from '@/components/projects/ProjectActions'
import { ActionContextMenu, ActionMenu } from '@/components/ui/ActionMenu'
import { projectQuery, type Project } from '@/lib/api/projects'
import { hasTime, shortDate } from '@/lib/format/time'
import { useContextMenuTrigger } from '@/lib/hooks/useContextMenuTrigger'

// One project in the hub: its name, what it is for and one quiet line of
// detail. What can be done with it sits in the "…" menu, which a right-click
// opens too.
export function ProjectCard({ project }: { project: Project }) {
  const queryClient = useQueryClient()
  const { actions, dialog } = useProjectActions(project)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const menuTriggers = useContextMenuTrigger(setMenu)
  const access = project.visibility ? ACCESS[project.visibility] : null
  const detail = [access?.label, hasTime(project.updated_at) ? `Updated ${shortDate(project.updated_at)}` : ''].filter(Boolean).join(' · ')
  return (
    <div className="relative">
      <Link
        to="/spaces/$spaceId"
        params={{ spaceId: project.id }}
        {...menuTriggers}
        // The project page and the Edit form both open from the full record.
        onPointerEnter={() => void queryClient.prefetchQuery(projectQuery(project.id))}
        className={`flex h-full min-h-[128px] flex-col rounded-[14px] border p-4 transition-[border-color,background-color,scale] duration-150 [-webkit-touch-callout:none] active:scale-[0.99] motion-reduce:transition-none ${
          menu ? 'border-ink/20 bg-surface' : 'border-border bg-surface/60 hover:border-ink/20 hover:bg-surface'
        }`}
      >
        <span className="truncate pr-8 text-[15px] font-medium text-ink">{project.name}</span>
        {project.description ? (
          <span className="mt-1 line-clamp-2 text-[13px] leading-[1.45] text-ink-2">{project.description}</span>
        ) : null}
        {detail ? (
          <span className="mt-auto flex items-center gap-1.5 pt-4 text-[12px] text-ink-3">
            {access ? <access.Icon size={12} className="shrink-0" aria-hidden /> : null}
            <span className="truncate">{detail}</span>
          </span>
        ) : null}
      </Link>
      <div className="absolute right-2.5 top-2.5">
        <ActionMenu
          label={`Actions for ${project.name}`}
          actions={actions}
          className="relative before:absolute before:-inset-1.5 before:content-['']"
        />
      </div>
      <ActionContextMenu label={project.name} actions={actions} point={menu} onClose={() => setMenu(null)} />
      {dialog}
    </div>
  )
}
