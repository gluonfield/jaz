import { Link } from '@tanstack/react-router'
import { Download, Play } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { documentFormat } from '@shared/fileReader'
import { loopTiming } from '@/components/loops/schedule'
import { ProjectDocumentPanel } from '@/components/projects/ProjectDocumentPanel'
import {
  projectFileUrl,
  projectMemorySource,
  type ProjectOverview,
  type ProjectOverviewState,
  type ProjectOverviewThread,
} from '@/lib/api/projects'
import { progressLabel, workerNarration } from '@/lib/projectOverview'

const STATE_ORDER: ProjectOverviewState[] = ['working', 'needs_attention', 'ready_for_review', 'idle', 'resolved']

const DOT: Record<ProjectOverviewState, string> = {
  working: 'project-breathe bg-running',
  needs_attention: 'bg-danger',
  ready_for_review: 'bg-primary',
  idle: 'bg-ink-3/40',
  resolved: 'bg-ok',
}

const ROW = 'flex min-h-11 min-w-0 items-center gap-2.5 rounded-control px-2.5 py-2 transition-colors duration-150 hover:bg-list-hover'
const EMPTY = 'px-2 py-6 text-center text-[12.5px] text-ink-3'

function threadLine(thread: ProjectOverviewThread): string {
  switch (thread.overview_state) {
    case 'working':
      return workerNarration(thread.worker) || 'Working'
    case 'needs_attention':
      return 'Needs you'
    case 'ready_for_review': {
      const prs = thread.git_repos?.flatMap(({ pr_number }) => pr_number ? [`PR #${pr_number}`] : [])
      return ['Ready for review', ...prs ?? []].join(', ')
    }
    case 'resolved':
      return 'Done'
  }
  return ''
}

function relative(iso: string | undefined): string {
  const date = new Date(iso ?? '')
  if (Number.isNaN(date.getTime())) return ''
  if (date.toDateString() === new Date().toDateString()) return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// Live work first: resolved threads leave the overview unless work below
// them still shows.
function live(nodes: ProjectOverviewThread[]): ProjectOverviewThread[] {
  return nodes.flatMap((node) => {
    const children = live(node.children ?? [])
    if (node.overview_state === 'resolved' && children.length === 0) return []
    return [{ ...node, children }]
  })
}

function flatten(nodes: ProjectOverviewThread[]): ProjectOverviewThread[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children ?? [])])
}

function ThreadRow({ thread, trailing }: { thread: ProjectOverviewThread; trailing?: ReactNode }) {
  const line = threadLine(thread)
  return (
    <Link to="/sessions/$sessionId" params={{ sessionId: thread.id }} className={ROW} data-thread-id={thread.id}>
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${DOT[thread.overview_state]}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink">{thread.title || 'Untitled chat'}</span>
        {line ? <span className="block truncate text-[12px] text-ink-3">{line}</span> : null}
      </span>
      {trailing}
    </Link>
  )
}

function TaskTree({ nodes }: { nodes: ProjectOverviewThread[] }) {
  return (
    <ul>
      {nodes.map((thread) => {
        const done = progressLabel(thread)
        return (
          <li key={thread.id}>
            <ThreadRow thread={thread} trailing={done ? <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{done}</span> : null} />
            {thread.children?.length ? (
              <div className="ml-[11px] border-l border-border pl-2">
                <TaskTree nodes={thread.children} />
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

type PanelProps = { overview: ProjectOverview; canEditMemory: boolean; onOpenVideo: (path: string) => void }

function OverviewPanel({ overview }: PanelProps) {
  const tree = live(overview.threads)
  if (tree.length === 0) return <p className={EMPTY}>Nothing is running in this project yet.</p>
  const { working_threads, needs_attention, ready_for_review } = overview.counts
  const status = [
    { count: working_threads, label: 'Working', dot: 'bg-running' },
    { count: needs_attention, label: 'Needs you', dot: 'bg-danger' },
    { count: ready_for_review, label: 'For review', dot: 'bg-primary' },
  ].filter(({ count }) => count > 0)

  return (
    <div className="flex flex-col gap-3">
      {status.length ? <ul aria-label="Thread status" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-ink/8 px-2.5 pb-3">
        {status.map(({ count, label, dot }) => (
          <li key={label} className="flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
            <span aria-hidden className={`size-1.5 rounded-full ${dot}`} />
            <span className="tabular-nums">{count}</span> {label}
          </li>
        ))}
      </ul> : null}
      <TaskTree nodes={tree} />
    </div>
  )
}

function ThreadsPanel({ overview }: PanelProps) {
  const all = flatten(overview.threads).sort(
    (a, b) => STATE_ORDER.indexOf(a.overview_state) - STATE_ORDER.indexOf(b.overview_state) || (b.last_attention_at ?? '').localeCompare(a.last_attention_at ?? ''),
  )
  if (all.length === 0) return <p className={EMPTY}>No chats in this project yet.</p>
  return (
    <ul>
      {all.map((thread) => (
        <li key={thread.id}>
          <ThreadRow thread={thread} trailing={<span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{relative(thread.last_attention_at ?? thread.updated_at)}</span>} />
        </li>
      ))}
    </ul>
  )
}

function ArtifactsPanel({ overview }: PanelProps) {
  if (overview.artifacts.length === 0) return <p className={EMPTY}>Artifacts made in this project appear here.</p>
  return (
    <ul>
      {overview.artifacts.map((artifact) => {
        const body = (
          <>
            <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{artifact.title}</span>
            <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{relative(artifact.updated_at)}</span>
          </>
        )
        return (
          <li key={artifact.id}>
            {artifact.app_id ? (
              <Link to="/apps/$appId" params={{ appId: artifact.app_id }} className={ROW}>
                {body}
              </Link>
            ) : artifact.thread_id ? (
              <Link to="/sessions/$sessionId" params={{ sessionId: artifact.thread_id }} className={ROW}>
                {body}
              </Link>
            ) : (
              <span className={ROW}>{body}</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function FilesPanel({ overview, onOpenVideo }: PanelProps) {
  const files = overview.files.filter((file) => file.kind === 'file')
  if (files.length === 0) return <p className={EMPTY}>No files in this project yet.</p>
  return (
    <ul>
      {files.map((file) => {
        const link = { href: projectFileUrl(overview.project.id, file.path), download: file.name, title: file.path }
        const label = <span className="min-w-0 flex-1 truncate text-left text-[13px] text-ink">{file.path}</span>
        const details = (
          <>
            <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{size(file.size_bytes)}</span>
            <Download size={12} className="shrink-0 text-ink-3" />
          </>
        )
        if (documentFormat(file.name) !== 'video') {
          return <li key={file.path}><a {...link} className={ROW}>{label}{details}</a></li>
        }
        return (
          <li key={file.path} className={ROW}>
            <button type="button" onClick={() => onOpenVideo(file.path)} title={file.path} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
              <Play size={12} className="shrink-0" />
              {label}
            </button>
            <a {...link} aria-label={`Download ${file.name}`} className="flex items-center gap-2.5">{details}</a>
          </li>
        )
      })}
    </ul>
  )
}

function RoutinesPanel({ overview }: PanelProps) {
  if (overview.routines.length === 0) return <p className={EMPTY}>No routines run in this project.</p>
  return (
    <ul>
      {overview.routines.map((routine) => (
        <li key={routine.id}>
          <Link to="/loops/$loopId" params={{ loopId: routine.id }} className={ROW}>
            <span
              aria-hidden
              className={`size-1.5 shrink-0 rounded-full ${routine.running ? 'project-breathe bg-running' : routine.effective_status === 'active' ? 'bg-ok' : 'bg-ink-3/40'}`}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-ink">{routine.name}</span>
              <span className="block truncate text-[12px] text-ink-3">
                {routine.running ? 'Running now' : routine.effective_status === 'paused' ? 'Paused' : loopTiming(routine)}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

function MemoryPanel({ overview, canEditMemory }: PanelProps) {
  return (
    <ProjectDocumentPanel
      source={projectMemorySource(overview.project.id)}
      canEdit={canEditMemory}
      description="Every chat in this project keeps this in mind."
      placeholder="Facts, decisions and context chats in this project should remember…"
      savedToast="Saved project memory"
    />
  )
}

const TABS = [
  { label: 'Overview', Panel: OverviewPanel },
  { label: 'Threads', Panel: ThreadsPanel },
  { label: 'Artifacts', Panel: ArtifactsPanel },
  { label: 'Files', Panel: FilesPanel },
  { label: 'Routines', Panel: RoutinesPanel },
  { label: 'Memory', Panel: MemoryPanel },
]

export function ProjectOverviewTabs(props: PanelProps) {
  const [tab, setTab] = useState(TABS[0])
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Overview sections" className="flex flex-wrap items-center gap-x-0.5 gap-y-1 border-b border-ink/8 pb-1">
        {TABS.map((item) => (
          <button
            key={item.label}
            type="button"
            role="tab"
            aria-selected={tab === item}
            onClick={() => setTab(item)}
            className={`relative min-h-10 shrink-0 cursor-pointer rounded-lg px-1.5 text-[12px] font-medium transition-colors ${
              tab === item ? 'bg-primary-soft text-primary-strong' : 'text-ink-2 hover:bg-list-hover hover:text-ink'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <tab.Panel {...props} />
    </div>
  )
}
