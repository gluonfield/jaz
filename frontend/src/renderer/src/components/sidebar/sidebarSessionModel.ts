import type { Project } from '@/lib/api/projects'
import type { Session } from '@/lib/api/types'

export const SESSION_PAGE_SIZE = 50
const PROJECT_SESSION_LIMIT = 5
const UNGROUPED_BLOCK_KEY = 'ungrouped'
export type SessionBlockKey = `project:${string}` | typeof UNGROUPED_BLOCK_KEY

export type SidebarGroupBy = 'project' | 'date' | 'status' | 'none'
export type SidebarSortBy = 'updated' | 'created'
export type SidebarShowFilter = 'all' | 'active' | 'unread'

export interface SidebarFilterOptions {
  projects?: Project[]
  groupBy?: SidebarGroupBy
  sortBy?: SidebarSortBy
  show?: SidebarShowFilter
  now?: Date
}

export interface SessionListItem {
  session: Session
  child: boolean
}

export type SessionProjectGroup = {
  key: string
  label: string
  items: SessionListItem[]
  project?: Project
}

export type SessionSections = {
  pinnedItems: SessionListItem[]
  recentItems: SessionListItem[]
  groups: SessionProjectGroup[]
  ungrouped: SessionListItem[]
}

export type SessionDisplayBlock =
  | { kind: 'project'; key: `project:${string}`; group: SessionProjectGroup; items: SessionListItem[]; collapsed: boolean }
  | { kind: 'ungrouped'; key: typeof UNGROUPED_BLOCK_KEY; items: SessionListItem[]; total: number }

export function sessionProjectBlockKey(key: string): `project:${string}` {
  return `project:${key}`
}

function withLocalChildState(items: SessionListItem[]): SessionListItem[] {
  const ids = new Set(items.map((item) => item.session.id))
  return items.map((item) => ({
    ...item,
    child: item.child && Boolean(item.session.parent_id && ids.has(item.session.parent_id)),
  }))
}

// Chats group by their project; a child follows its parent.
function sessionsByProject(items: SessionListItem[], projects: Project[], keepEmpty: boolean) {
  const groups = new Map<string, SessionProjectGroup>(projects.map((project) => [
    project.id,
    { key: project.id, label: project.name, items: [], project },
  ]))
  const byID = new Map(items.map((item) => [item.session.id, item]))
  const ungrouped: SessionListItem[] = []
  for (const item of items) {
    const parent = item.child && item.session.parent_id ? byID.get(item.session.parent_id) : undefined
    const group = groups.get((parent ?? item).session.space_id ?? '')
    if (group) group.items.push(item)
    else ungrouped.push(item)
  }
  return {
    groups: [...groups.values()]
      .filter((group) => keepEmpty || group.items.length > 0)
      .map((group) => ({ ...group, items: withLocalChildState(group.items) })),
    ungrouped: withLocalChildState(ungrouped),
  }
}

function sessionTime(session: Session, sortBy: SidebarSortBy = 'updated'): number {
  const raw = sortBy === 'created'
    ? (session.created_at || session.updated_at || session.last_attention_at)
    : (session.last_attention_at || session.updated_at)
  const ms = Date.parse(raw)
  return Number.isNaN(ms) ? 0 : ms
}

function matchesShowFilter(session: Session, show: SidebarShowFilter): boolean {
  if (show === 'unread') return Boolean(session.unread)
  if (show === 'active') return session.status === 'running' || Boolean(session.unread)
  return true
}

function sessionChildren(sessions: Session[]): Map<string, Session[]> {
  const children = new Map<string, Session[]>()
  for (const session of sessions) {
    const parent = session.parent_id
    if (!parent || parent === session.id) continue
    const siblings = children.get(parent)
    if (siblings) siblings.push(session)
    else children.set(parent, [session])
  }
  return children
}

function groupSessionsForDisplay(sessions: Session[], sortBy: SidebarSortBy): SessionListItem[] {
  const ids = new Set(sessions.map((session) => session.id))
  const children = sessionChildren(sessions)
  const roots = sessions.filter((session) => !session.parent_id || session.parent_id === session.id || !ids.has(session.parent_id))

  const groupTimes = new Map<string, number>()
  const groupTime = (session: Session, visiting = new Set<string>()): number => {
    const cached = groupTimes.get(session.id)
    if (cached !== undefined) return cached
    if (visiting.has(session.id)) return sessionTime(session, sortBy)

    visiting.add(session.id)
    let latest = sessionTime(session, sortBy)
    for (const child of children.get(session.id) ?? []) {
      latest = Math.max(latest, groupTime(child, visiting))
    }
    visiting.delete(session.id)
    groupTimes.set(session.id, latest)
    return latest
  }

  const compareGroups = (a: Session, b: Session): number =>
    groupTime(b) - groupTime(a) || sessionTime(b, sortBy) - sessionTime(a, sortBy) || a.id.localeCompare(b.id)

  const ordered: SessionListItem[] = []
  const emitted = new Set<string>()
  const append = (session: Session, isChild: boolean) => {
    if (emitted.has(session.id)) return
    emitted.add(session.id)
    ordered.push({ session, child: isChild })
    for (const sub of [...(children.get(session.id) ?? [])].sort(compareGroups)) {
      append(sub, true)
    }
  }

  for (const root of [...roots].sort(compareGroups)) append(root, false)
  for (const session of [...sessions].sort(compareGroups)) append(session, false)
  return ordered
}

function pinnedFamilyIDs(sessions: Session[]): Set<string> {
  const pinned = new Set<string>()
  const pending = sessions.filter((session) => session.pinned)
  if (!pending.length) return pinned
  const children = sessionChildren(sessions)
  for (const session of pending) {
    if (pinned.has(session.id)) continue
    pinned.add(session.id)
    for (const child of children.get(session.id) ?? []) pending.push(child)
  }
  return pinned
}

const DATE_BUCKETS = [
  { key: 'date:today', label: 'Today' },
  { key: 'date:yesterday', label: 'Yesterday' },
  { key: 'date:7d', label: 'Previous 7 days' },
  { key: 'date:30d', label: 'Previous 30 days' },
  { key: 'date:older', label: 'Older' },
] as const

const STATUS_BUCKETS = [
  { key: 'status:running', label: 'Running' },
  { key: 'status:unread', label: 'Unread' },
  { key: 'status:attention', label: 'Needs attention' },
  { key: 'status:idle', label: 'Idle' },
] as const

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function dateBucketKey(ms: number, now: Date): string {
  const todayStart = startOfDay(now)
  const dayMs = 24 * 60 * 60 * 1000
  if (ms >= todayStart) return 'date:today'
  if (ms >= todayStart - dayMs) return 'date:yesterday'
  if (ms >= todayStart - 7 * dayMs) return 'date:7d'
  if (ms >= todayStart - 30 * dayMs) return 'date:30d'
  return 'date:older'
}

function statusBucketKey(session: Session): string {
  if (session.status === 'running') return 'status:running'
  if (session.unread) return 'status:unread'
  if (session.status === 'error' || session.status === 'interrupted') return 'status:attention'
  return 'status:idle'
}

function groupByBuckets(
  items: SessionListItem[],
  order: ReadonlyArray<{ key: string; label: string }>,
  bucketKeyOf: (item: SessionListItem) => string,
): SessionProjectGroup[] {
  const buckets = new Map<string, SessionProjectGroup>(
    order.map((entry) => [entry.key, { key: entry.key, label: entry.label, items: [] }]),
  )
  for (const item of items) {
    const bucket = buckets.get(bucketKeyOf(item))
    if (bucket) bucket.items.push(item)
  }
  return [...buckets.values()]
    .filter((bucket) => bucket.items.length > 0)
    .map((bucket) => ({ ...bucket, items: withLocalChildState(bucket.items) }))
}

export function sidebarSessionSections(sessions: Session[], options: SidebarFilterOptions = {}): SessionSections {
  const sortBy = options.sortBy ?? 'updated'
  const show = options.show ?? 'all'
  const groupBy = options.groupBy ?? 'project'
  const now = options.now ?? new Date()

  const visible = show === 'all' ? sessions : sessions.filter((session) => matchesShowFilter(session, show))
  const pinned = pinnedFamilyIDs(visible)
  const pinnedItems = groupSessionsForDisplay(visible.filter((session) => pinned.has(session.id)), sortBy)
  const recentItems = groupSessionsForDisplay(visible.filter((session) => !pinned.has(session.id)), sortBy)

  if (groupBy === 'none') {
    return { pinnedItems, recentItems, groups: [], ungrouped: recentItems }
  }
  if (groupBy === 'date') {
    return {
      pinnedItems,
      recentItems,
      groups: groupByBuckets(recentItems, DATE_BUCKETS, (item) => dateBucketKey(sessionTime(item.session, sortBy), now)),
      ungrouped: [],
    }
  }
  if (groupBy === 'status') {
    return {
      pinnedItems,
      recentItems,
      groups: groupByBuckets(recentItems, STATUS_BUCKETS, (item) => statusBucketKey(item.session)),
      ungrouped: [],
    }
  }
  return { pinnedItems, recentItems, ...sessionsByProject(recentItems, options.projects ?? [], show === 'all') }
}

export function applySessionDragOrder(
  groups: SessionProjectGroup[],
  order: SessionBlockKey[] | null,
): SessionProjectGroup[] {
  if (!order) return groups
  const rank = new Map(order.map((key, index) => [key, index]))
  return [...groups].sort(
    (a, b) =>
      (rank.get(sessionProjectBlockKey(a.key)) ?? order.length) -
      (rank.get(sessionProjectBlockKey(b.key)) ?? order.length),
  )
}

// Starred first, then the viewer's own order on this device, then the server's.
export function orderProjects(projects: Project[], order: string[]): Project[] {
  const rank = new Map(order.map((id, index) => [id, index]))
  return [...projects].sort((a, b) =>
    Number(Boolean(b.starred)) - Number(Boolean(a.starred)) ||
    (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length))
}

export function sessionPage(items: SessionListItem[], limit: number) {
  return { items: items.slice(0, limit), total: items.length }
}

export function sessionDisplayBlocks(
  groups: SessionProjectGroup[],
  ungrouped: SessionListItem[],
  expandedProjects: Set<string>,
  showAllUngrouped: boolean,
  collapsedProjects: Set<string>,
): SessionDisplayBlock[] {
  const blocks: SessionDisplayBlock[] = groups.map((group) => ({
    kind: 'project',
    key: sessionProjectBlockKey(group.key),
    group,
    items: sessionPage(group.items, expandedProjects.has(group.key) ? group.items.length : PROJECT_SESSION_LIMIT).items,
    collapsed: collapsedProjects.has(group.key),
  }))
  if (!ungrouped.length) return blocks

  blocks.push({
    kind: 'ungrouped',
    key: UNGROUPED_BLOCK_KEY,
    ...sessionPage(ungrouped, showAllUngrouped ? ungrouped.length : PROJECT_SESSION_LIMIT),
  })
  return blocks
}
