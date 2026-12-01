import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Archive, Folder, FolderOpen, Lock, SquarePen, Users } from 'lucide-react'
import { motion, Reorder, type Transition, useDragControls } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { AnimatedList, AnimatedListItem } from '@/components/ui/AnimatedList'
import { ProjectModal } from '@/components/projects/ProjectModal'
import { Collapse } from '@/components/ui/Collapse'
import { HoverCardGroup } from '@/components/ui/HoverCard'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { projectsQuery, type Project } from '@/lib/api/projects'
import { sidebarSessionsQuery } from '@/lib/api/sessions'
import { useShowModelIcons } from '@/lib/appearance'
import { useCloudSession, useIsCloudViewer } from '@/lib/cloudSession'
import { modalDialogOpen } from '@/lib/dom/modal'
import { useContextMenuTrigger } from '@/lib/hooks/useContextMenuTrigger'
import { useMetaHeld } from '@/lib/hooks/useMetaHeld'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { useProjectOrder } from '@/lib/projectOrder'
import { ProjectActions } from './ProjectActions'
import { SessionRow } from './SessionRow'
import { useThreadDropTarget } from './threadDrop'
import {
  SidebarOrganizationMenu,
  type SidebarViewState,
  useSidebarView,
} from './SidebarOrganizationMenu'
import {
  applySessionDragOrder,
  orderProjects,
  sessionDisplayBlocks,
  sessionPage,
  sidebarSessionSections,
  SESSION_PAGE_SIZE,
  type SessionBlockKey,
  type SessionDisplayBlock,
  type SessionListItem,
} from './sidebarSessionModel'

const COLLAPSED_PROJECTS_KEY = 'jaz.sidebar.collapsedProjects'
const MORE_ACTION_CLASS =
  'flex h-[30px] items-center rounded-lg pr-2.5 text-[13px] text-ink-3 opacity-80 transition-[background-color,color,opacity] duration-150 hover:bg-list-hover hover:text-ink hover:opacity-100 max-sm:h-11 max-sm:pr-3 max-sm:text-[15px]'
const SECTION_LABEL_CLASS = 'text-[13px] font-medium text-ink-3 max-sm:text-[15px]'
const GROUP_LABEL_CLASS = 'text-[13px] font-medium text-ink max-sm:text-[15px]'
const ROW_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 34 }

function storedCollapsedProjects(): Set<string> {
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(COLLAPSED_PROJECTS_KEY) ?? '[]')
    return new Set(Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string') : [])
  } catch {
    return new Set()
  }
}

function storeCollapsedProjects(paths: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...paths]))
  } catch {
    // This preference should never break the sidebar when storage is unavailable.
  }
}

function useThreadShortcuts(items: SessionListItem[], enabled: boolean): boolean {
  const navigate = useNavigate()
  const metaHeld = useMetaHeld(enabled)
  useWindowEvent(
    'keydown',
    (event) => {
      if (!event.metaKey || event.defaultPrevented || event.altKey || event.ctrlKey) return
      if (!/^[1-9]$/.test(event.key) || modalDialogOpen()) return
      const item = items[Number(event.key) - 1]
      if (!item) return
      event.preventDefault()
      navigate({ to: '/sessions/$sessionId', params: { sessionId: item.session.id } })
    },
    enabled,
  )
  return metaHeld
}

function SessionRows({
  items,
  groupKey,
  shortcutByID,
  shortcutMode,
  reserveIconSpace = true,
}: {
  items: SessionListItem[]
  groupKey?: string
  shortcutByID: Map<string, number>
  shortcutMode: boolean
  reserveIconSpace?: boolean
}) {
  const showRuntimeBadge = useShowModelIcons()
  return (
    <div className="flex flex-col gap-px">
      <AnimatedList>
        {items.map((item) => (
          <AnimatedListItem
            key={item.session.id}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
          >
            <SessionRow
              session={item.session}
              child={item.child}
              groupKey={groupKey}
              shortcutIndex={shortcutByID.get(item.session.id)}
              shortcutMode={shortcutMode}
              showRuntimeBadge={showRuntimeBadge}
              reserveIconSpace={reserveIconSpace}
            />
          </AnimatedListItem>
        ))}
      </AnimatedList>
    </div>
  )
}

function PinnedSessions({
  items,
  shortcutByID,
  shortcutMode,
}: {
  items: SessionListItem[]
  shortcutByID: Map<string, number>
  shortcutMode: boolean
}) {
  if (!items.length) return null
  return (
    <div>
      <p
        className={`flex h-[30px] items-center px-2.5 max-sm:h-11 max-sm:px-3 ${SECTION_LABEL_CLASS}`}
      >
        Pinned
      </p>
      <SessionRows items={items} shortcutByID={shortcutByID} shortcutMode={shortcutMode} />
    </div>
  )
}

function ProjectIcon({ project }: { project: Project }) {
  const Icon = project.visibility === 'private' ? Lock : project.visibility === 'team' ? Users : Folder
  return (
    <span className="grid size-[18px] shrink-0 place-items-center">
      <Icon size={15} className="text-ink-2" />
    </span>
  )
}

function ProjectGroup({
  block,
  onToggle,
  onShowMore,
  onReorderEnd,
  shortcutByID,
  shortcutMode,
}: {
  block: Extract<SessionDisplayBlock, { kind: 'project' }>
  onToggle: () => void
  onShowMore: () => void
  onReorderEnd: () => void
  shortcutByID: Map<string, number>
  shortcutMode: boolean
}) {
  const navigate = useNavigate()
  const isViewer = useIsCloudViewer()
  const dragControls = useDragControls()
  const { group, items, collapsed } = block
  const { project } = group
  const { over, dropProps } = useThreadDropTarget(group)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const menuTriggers = useContextMenuTrigger((point) => {
    dragControls.cancel()
    setMenu(point)
  })
  const hasThreads = group.items.length > 0
  const rowHoverActionClass = `grid size-6 place-items-center rounded-md text-ink-3 transition-colors duration-150 hover:bg-surface-2 hover:text-ink focus-visible:opacity-100 group-hover/project:opacity-100 [@media(hover:none)]:opacity-100 ${hasThreads ? 'opacity-0' : ''}`
  const handleTap = () => {
    if (menu) return
    if (hasThreads) onToggle()
    else if (project) void navigate({ to: '/spaces/$spaceId', params: { spaceId: project.id } })
  }

  return (
    <Reorder.Item
      as="div"
      value={block.key}
      layout="position"
      transition={ROW_SPRING}
      dragListener={false}
      dragControls={dragControls}
      onDragEnd={project ? onReorderEnd : undefined}
    >
      <div
        {...dropProps}
        {...(project ? menuTriggers : {})}
        className={`group/project flex h-[30px] items-center justify-between rounded-lg pr-1 ring-1 ring-inset transition-[background-color,box-shadow] duration-150 [-webkit-touch-callout:none] max-sm:h-11 ${
          over ? 'bg-primary/10 ring-primary/55' : menu ? 'bg-list-hover ring-transparent' : 'ring-transparent hover:bg-list-hover'
        }`}
      >
        <motion.button
          type="button"
          onPointerDown={project ? (event) => dragControls.start(event) : undefined}
          onTap={handleTap}
          aria-expanded={hasThreads ? !collapsed : undefined}
          aria-label={hasThreads ? `${collapsed ? 'Expand' : 'Collapse'} ${group.label}` : `Open project ${group.label}`}
          className={`flex h-full min-w-0 flex-1 touch-none items-center gap-2 rounded-lg px-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
            project ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
          }`}
        >
          {project ? <ProjectIcon project={project} /> : null}
          <span
            className={`min-w-0 truncate ${project ? GROUP_LABEL_CLASS : SECTION_LABEL_CLASS}`}
            title={group.label}
          >
            {group.label}
          </span>
        </motion.button>
        {project ? (
          <div className="flex items-center gap-0.5">
            <Link
              to="/spaces/$spaceId"
              params={{ spaceId: project.id }}
              className={rowHoverActionClass}
              aria-label={`Open project ${group.label}`}
              title={`Open ${group.label}`}
            >
              <FolderOpen size={13} />
            </Link>
            {!isViewer ? (
              <Link
                to="/new"
                search={{ space: project.id }}
                className={rowHoverActionClass}
                aria-label={`New chat in ${group.label}`}
                title={`New chat in ${group.label}`}
              >
                <SquarePen size={13} />
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
      {project ? <ProjectActions project={project} point={menu} onClose={() => setMenu(null)} /> : null}
      {hasThreads ? (
        <Collapse open={!collapsed}>
          <SessionRows
            items={items}
            groupKey={group.key}
            shortcutByID={shortcutByID}
            shortcutMode={shortcutMode}
            reserveIconSpace={Boolean(project)}
          />
          {items.length < group.items.length ? (
            <button
              type="button"
              onClick={onShowMore}
              className={`${MORE_ACTION_CLASS} ${project ? 'pl-9 max-sm:pl-10' : 'pl-2.5 max-sm:pl-3'}`}
            >
              Show More
            </button>
          ) : null}
        </Collapse>
      ) : null}
    </Reorder.Item>
  )
}

function ArchivedProject({ project }: { project: Project }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const menuTriggers = useContextMenuTrigger(setMenu)
  return (
    <>
      <Link
        to="/spaces/$spaceId"
        params={{ spaceId: project.id }}
        {...menuTriggers}
        className="flex h-[30px] items-center gap-2 rounded-lg px-2.5 text-[13px] text-ink-2 transition-colors duration-150 hover:bg-list-hover hover:text-ink max-sm:h-11"
      >
        <span className="grid size-[18px] shrink-0 place-items-center">
          <Archive size={14} className="text-ink-3" />
        </span>
        <span className="min-w-0 truncate">{project.name}</span>
      </Link>
      <ProjectActions project={project} point={menu} onClose={() => setMenu(null)} />
    </>
  )
}

function ArchivedProjects({ projects }: { projects: Project[] }) {
  const [open, setOpen] = useState(false)
  if (!projects.length) return null
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`${MORE_ACTION_CLASS} w-full pl-2.5 max-sm:pl-3`}
      >
        Archived
      </button>
      <Collapse open={open}>
        {projects.map((project) => <ArchivedProject key={project.id} project={project} />)}
      </Collapse>
    </div>
  )
}

function UngroupedSessions({
  block,
  onShowMore,
  shortcutByID,
  shortcutMode,
}: {
  block: Extract<SessionDisplayBlock, { kind: 'ungrouped' }>
  onShowMore: () => void
  shortcutByID: Map<string, number>
  shortcutMode: boolean
}) {
  return (
    <div className="not-first:mt-3">
      <p
        className={`flex h-[30px] items-center px-2.5 max-sm:h-11 max-sm:px-3 ${SECTION_LABEL_CLASS}`}
      >
        Recents
      </p>
      <RecentSessionList
        items={block.items}
        total={block.total}
        onShowMore={onShowMore}
        shortcutByID={shortcutByID}
        shortcutMode={shortcutMode}
      />
    </div>
  )
}

function ProjectSessionList({
  blocks,
  archived,
  onReorder,
  onReorderEnd,
  onToggle,
  onExpand,
  onExpandUngrouped,
  shortcutByID,
  shortcutMode,
}: {
  blocks: SessionDisplayBlock[]
  archived: Project[]
  onReorder: (order: SessionBlockKey[]) => void
  onReorderEnd: () => void
  onToggle: (key: string) => void
  onExpand: (key: string) => void
  onExpandUngrouped: () => void
  shortcutByID: Map<string, number>
  shortcutMode: boolean
}) {
  const groups = blocks.filter((block) => block.kind === 'project')
  const ungrouped = blocks.find((block) => block.kind === 'ungrouped')
  return (
    <div className="flex flex-col gap-px">
      {groups.length ? (
        <Reorder.Group
          as="div"
          axis="y"
          values={groups.map((block) => block.key)}
          onReorder={onReorder}
          className="flex flex-col gap-px"
        >
          {groups.map((block) => (
            <ProjectGroup
              key={block.key}
              block={block}
              onToggle={() => onToggle(block.group.key)}
              onShowMore={() => onExpand(block.group.key)}
              onReorderEnd={onReorderEnd}
              shortcutByID={shortcutByID}
              shortcutMode={shortcutMode}
            />
          ))}
        </Reorder.Group>
      ) : null}
      <ArchivedProjects projects={archived} />
      {ungrouped ? (
        <UngroupedSessions
          block={ungrouped}
          onShowMore={onExpandUngrouped}
          shortcutByID={shortcutByID}
          shortcutMode={shortcutMode}
        />
      ) : null}
    </div>
  )
}

function RecentSessionList({
  items,
  total,
  onShowMore,
  shortcutByID,
  shortcutMode,
}: {
  items: SessionListItem[]
  total: number
  onShowMore: () => void
  shortcutByID: Map<string, number>
  shortcutMode: boolean
}) {
  if (!items.length) return null
  return (
    <div>
      <SessionRows
        items={items}
        shortcutByID={shortcutByID}
        shortcutMode={shortcutMode}
        reserveIconSpace={false}
      />
      {items.length < total ? (
        <button type="button" onClick={onShowMore} className={`${MORE_ACTION_CLASS} pl-2.5 max-sm:pl-3`}>
          Show more
        </button>
      ) : null}
    </div>
  )
}

export function SidebarSessions({ open }: { open: boolean }) {
  const navigate = useNavigate()
  const cloud = useCloudSession()
  const isViewer = useIsCloudViewer()
  const sessions = useQuery(sidebarSessionsQuery)
  const projects = useQuery(projectsQuery)
  const [projectOrder, setProjectOrder] = useProjectOrder()
  const [view, setView] = useSidebarView()
  const [visibleRecentCount, setVisibleRecentCount] = useState(SESSION_PAGE_SIZE)
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set())
  const [showAllUngrouped, setShowAllUngrouped] = useState(false)
  const [collapsedProjects, setCollapsedProjects] = useState(storedCollapsedProjects)
  const [dragOrder, setDragOrder] = useState<SessionBlockKey[] | null>(null)
  const [createProjectOpen, setCreateProjectOpen] = useState(false)
  useEffect(() => storeCollapsedProjects(collapsedProjects), [collapsedProjects])
  useEffect(() => {
    setDragOrder(null)
    setVisibleRecentCount(SESSION_PAGE_SIZE)
    setShowAllUngrouped(false)
  }, [cloud.activeWorkspaceId])

  const listed = useMemo(
    () => orderProjects((projects.data ?? []).filter((project) => !project.archived), projectOrder),
    [projectOrder, projects.data],
  )
  const archived = useMemo(() => (projects.data ?? []).filter((project) => project.archived), [projects.data])
  const sections = useMemo(
    () => sidebarSessionSections(sessions.data ?? [], {
      projects: listed,
      groupBy: view.groupBy,
      sortBy: view.sortBy,
      show: view.show,
    }),
    [listed, sessions.data, view.groupBy, view.show, view.sortBy],
  )
  const groups = useMemo(
    () => (view.groupBy === 'project' ? applySessionDragOrder(sections.groups, dragOrder) : sections.groups),
    [dragOrder, sections.groups, view.groupBy],
  )
  const blocks = useMemo(
    () => sessionDisplayBlocks(
      groups,
      sections.ungrouped,
      expandedProjects,
      showAllUngrouped,
      collapsedProjects,
    ),
    [collapsedProjects, expandedProjects, groups, sections.ungrouped, showAllUngrouped],
  )
  const recentPage = useMemo(
    () => sessionPage(sections.recentItems, visibleRecentCount),
    [sections.recentItems, visibleRecentCount],
  )
  const hasAnySessions = (sessions.data?.length ?? 0) > 0
  const hasVisibleSessions = sections.pinnedItems.length > 0 || sections.recentItems.length > 0
  const shortcutItems = useMemo(
    () => [
      ...sections.pinnedItems,
      ...(view.groupBy !== 'none'
        ? blocks.flatMap((block) => block.kind === 'project' && block.collapsed ? [] : block.items)
        : recentPage.items),
    ].slice(0, 9),
    [blocks, recentPage.items, sections.pinnedItems, view.groupBy],
  )
  const shortcutByID = useMemo(
    () => new Map(shortcutItems.map((item, index) => [item.session.id, index + 1])),
    [shortcutItems],
  )
  const shortcutMode = useThreadShortcuts(shortcutItems, open && hasVisibleSessions)

  const changeView = (next: SidebarViewState) => {
    setView(next)
    setDragOrder(null)
  }
  const expandProject = (key: string) => {
    setExpandedProjects((current) => new Set(current).add(key))
  }
  const toggleProject = (key: string) => {
    setCollapsedProjects((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const commitReorder = () => {
    if (!dragOrder) return
    const moved = groups.flatMap((group) => (group.project ? [group.key] : []))
    setProjectOrder([...moved, ...listed.map((project) => project.id).filter((id) => !moved.includes(id))])
    setDragOrder(null)
  }

  if (sessions.isPending || (view.groupBy === 'project' && projects.isPending)) {
    return <SkeletonRows count={4} />
  }
  if (sessions.isError && !sessions.data) {
    return <p className="px-2.5 py-1 text-[13px] text-ink-3">Backend unreachable</p>
  }


  return (
    <HoverCardGroup>
      <section className="flex shrink-0 flex-col gap-3">
        <PinnedSessions
          items={sections.pinnedItems}
          shortcutByID={shortcutByID}
          shortcutMode={shortcutMode}
        />
        <div>
          <SidebarOrganizationMenu
            view={view}
            onChange={changeView}
            onCreateProject={isViewer ? undefined : () => setCreateProjectOpen(true)}
          />
          {view.groupBy !== 'none' ? (
            <ProjectSessionList
              blocks={blocks}
              archived={view.groupBy === 'project' ? archived : []}
              onReorder={setDragOrder}
              onReorderEnd={commitReorder}
              onToggle={toggleProject}
              onExpand={expandProject}
              onExpandUngrouped={() => setShowAllUngrouped(true)}
              shortcutByID={shortcutByID}
              shortcutMode={shortcutMode}
            />
          ) : (
            <RecentSessionList
              {...recentPage}
              onShowMore={() => setVisibleRecentCount((count) => count + SESSION_PAGE_SIZE)}
              shortcutByID={shortcutByID}
              shortcutMode={shortcutMode}
            />
          )}
          {!hasAnySessions && blocks.length === 0 ? (
            <p className="px-2.5 py-1 text-[13px] text-ink-3">No chats yet</p>
          ) : hasAnySessions && !hasVisibleSessions && view.show !== 'all' ? (
            <p className="px-2.5 py-1 text-[13px] text-ink-3">No matching chats</p>
          ) : null}
        </div>
        {createProjectOpen ? (
          <ProjectModal
            onClose={() => setCreateProjectOpen(false)}
            onCreated={(created) => void navigate({ to: '/spaces/$spaceId', params: { spaceId: created.id } })}
          />
        ) : null}
      </section>
    </HoverCardGroup>
  )
}
