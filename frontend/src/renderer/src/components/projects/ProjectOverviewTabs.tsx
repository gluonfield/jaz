import { Link } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import { useState, type ReactNode } from 'react'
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

type Tab = 'overview' | 'threads' | 'artifacts' | 'files' | 'routines' | 'memory'

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'threads', label: 'Threads' },
  { id: 'artifacts', label: 'Artifacts' },
  { id: 'files', label: 'Files' },
  { id: 'routines', label: 'Routines' },
  { id: 'memory', label: 'Memory' },
]

const STATE_ORDER: ProjectOverviewState[] = ['working', 'needs_attention', 'ready_for_review', 'idle', 'resolved']

const DOT: Record<ProjectOverviewState, string> = {
  working: 'project-breathe bg-running',
  needs_attention: 'bg-danger',
  ready_for_review: 'bg-primary',
  idle: 'bg-ink-3/40',
  resolved: 'bg-ok',
}

const ROW = 'flex min-w-0 items-center gap-2.5 rounded-control px-2 py-1.5 transition-colors duration-150 hover:bg-surface-2/60'
const EMPTY = 'px-2 py-6 text-center text-[12.5px] text-ink-3'

function threadLine(thread: ProjectOverviewThread): string {
  switch (thread.overview_state) {
    case 'working':
      return workerNarration(thread.worker)
    case 'needs_attention':
      return 'Needs you'
    case 'ready_for_review':
      return thread.git_pr_number ? `Ready for review, PR #${thread.git_pr_number}` : 'Ready for review'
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
        <span className="block truncate text-[13px] text-ink">{thread.title || 'Untitled chat'}</span>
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

function summary(counts: ProjectOverview['counts']): string {
  return [
    [counts.working_threads, 'working'],
    [counts.needs_attention, 'need you'],
    [counts.ready_for_review, 'ready for review'],
  ]
    .filter(([count]) => Number(count) > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(', ')
}

export function ProjectOverviewTabs({ overview, canEditMemory }: { overview: ProjectOverview; canEditMemory: boolean }) {
  const [tab, setTab] = useState<Tab>('overview')
  const projectId = overview.project.id
  const tree = live(overview.threads)
  const all = flatten(overview.threads).sort(
    (a, b) => STATE_ORDER.indexOf(a.overview_state) - STATE_ORDER.indexOf(b.overview_state) || (b.last_attention_at ?? '').localeCompare(a.last_attention_at ?? ''),
  )
  const line = summary(overview.counts)
  const files = overview.files.filter((file) => file.kind === 'file')

  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Overview sections" className="flex items-center overflow-x-auto border-b border-border/70">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`relative -mb-px shrink-0 cursor-pointer border-b-2 px-1.5 py-2 text-[12px] font-medium transition-colors ${
              tab === item.id ? 'border-primary text-ink' : 'border-transparent text-ink-3 hover:text-ink'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        tree.length === 0 ? (
          <p className={EMPTY}>Nothing is running in this project yet.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {line ? <p className="px-2 text-[12px] text-ink-3">{line}</p> : null}
            <TaskTree nodes={tree} />
          </div>
        )
      ) : tab === 'threads' ? (
        all.length === 0 ? (
          <p className={EMPTY}>No chats in this project yet.</p>
        ) : (
          <ul>
            {all.map((thread) => (
              <li key={thread.id}>
                <ThreadRow thread={thread} trailing={<span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{relative(thread.last_attention_at ?? thread.updated_at)}</span>} />
              </li>
            ))}
          </ul>
        )
      ) : tab === 'artifacts' ? (
        overview.artifacts.length === 0 ? (
          <p className={EMPTY}>Apps and artifacts made in this project appear here.</p>
        ) : (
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
      ) : tab === 'files' ? (
        files.length === 0 ? (
          <p className={EMPTY}>No files in this project yet.</p>
        ) : (
          <ul>
            {files.map((file) => (
              <li key={file.path}>
                <a href={projectFileUrl(projectId, file.path)} download={file.name} className={ROW} title={file.path}>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{file.path}</span>
                  <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{size(file.size_bytes)}</span>
                  <Download size={12} className="shrink-0 text-ink-3" />
                </a>
              </li>
            ))}
          </ul>
        )
      ) : tab === 'routines' ? (
        overview.routines.length === 0 ? (
          <p className={EMPTY}>No routines run in this project.</p>
        ) : (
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
      ) : (
        <ProjectDocumentPanel
          key="memory"
          source={projectMemorySource(projectId)}
          canEdit={canEditMemory}
          description="Every chat in this project keeps this in mind."
          placeholder="Facts, decisions and context chats in this project should remember…"
          savedToast="Saved project memory"
        />
      )}
    </div>
  )
}
