import { useQuery } from '@tanstack/react-query'
import { ChevronDown, FolderGit2, LoaderCircle, RefreshCw } from 'lucide-react'
import { memo, useEffect, useState, type ReactNode } from 'react'
import { sessionRepoChangesQuery, sessionRepoFileDiffQuery, sessionRepoQuery, type ThreadChangedFile } from '@/lib/api/threadRepo'
import { fileKey } from '@/lib/api/types'
import { DiffView, FileCounts } from '@/components/session/DiffView'

interface UnifiedChangedFile {
  key: string
  label: string
  path: string
  badge?: ReactNode
  meta?: ReactNode
  binary?: boolean
  file: ThreadChangedFile
}

interface UnifiedDiffSource {
  resetKey: string
  base?: string
  title: string
  subtitle: string
  subtitleTitle?: string
  summary?: string
  repos: string[]
  selectedRepo: string
  selector?: string
  loadingLabel?: string
  error?: { message: string; retryLabel: string; onRetry: () => void }
  emptyMessage?: string
  files: UnifiedChangedFile[]
}

function useCodeDiffSource(sessionId: string, visible: boolean, cloud: boolean, selectedRepo?: string): UnifiedDiffSource {
  const status = useQuery({ ...sessionRepoQuery(sessionId, cloud), enabled: visible })
  const repo = status.data
  const repos = repo?.repos ?? []
  const active = repos.find((candidate) => candidate.repo === selectedRepo) ?? repos[0]
  const selector = cloud ? active?.mount_dir || active?.repo || '' : ''
  const changes = useQuery({
    ...sessionRepoChangesQuery(sessionId, selector, cloud),
    enabled: visible && (!cloud || Boolean(active)),
  })
  const data = changes.isError ? undefined : changes.data
  const base = data?.base_kind === 'head' ? `HEAD ${shortRef(data.base || '')}`
    : data?.base_kind === 'fork' ? `Merge base ${shortRef(data.base || '')}`
      : data?.base_kind === 'empty' ? 'Empty tree'
        : data?.base ? `Base ${shortRef(data.base)}` : 'Base unknown'
  const baseBranch = data?.base_branch || active?.base_branch || ''
  const branch = data?.branch || active?.branch || baseBranch
  const checkout = repo?.is_worktree ? 'Worktree' : repo?.git ? 'Local checkout' : 'Checkout'
  const error = status.error ?? changes.error
  const files = data?.files ?? []
  return {
    resetKey: JSON.stringify([sessionId, selector]),
    base: data?.base,
    title: cloud ? active?.repo || 'Cloud repositories' : [checkout, repo?.branch].filter(Boolean).join(' · '),
    subtitle: cloud ? [baseBranch, branch].filter(Boolean).join(' → ') || 'Code changes' : `${base} → working tree`,
    subtitleTitle: data?.base,
    summary: data ? `${files.length} ${files.length === 1 ? 'file' : 'files'} · +${data.total_added} −${data.total_deleted}` : undefined,
    repos: repos.map((item) => item.repo),
    selectedRepo: active?.repo ?? '',
    selector,
    loadingLabel: status.isPending && cloud ? 'Loading repositories…'
      : changes.isPending && (!cloud || active) ? 'Loading changes…' : undefined,
    error: error ? {
      message: `Couldn’t check code changes: ${error.message}`,
      retryLabel: 'Retry code changes',
      onRetry: () => void (status.error ? status.refetch() : changes.refetch()),
    } : undefined,
    emptyMessage: cloud && !active ? 'No repository is attached to this Cloud thread.'
      : data && !files.length ? cloud ? `No changes against ${baseBranch || 'the base branch'} yet.`
        : data.base_kind === 'head' ? 'No uncommitted changes in this checkout.' : 'No changes against this base in this checkout.'
        : undefined,
    files: files.map((file) => ({
      key: fileKey(file) + (file.source ? `:${file.source}` : ''),
      label: `${file.old_path ? `${file.old_path} → ` : ''}${file.path}`,
      path: file.path,
      badge: file.source === 'workspace' || file.status !== 'modified'
        ? <span className="shrink-0 text-[11px] text-ink-3">{file.source === 'workspace' ? 'workspace' : file.status === 'untracked' ? 'new' : file.status}</span>
        : undefined,
      meta: <FileCounts file={file} />,
      binary: file.binary,
      file,
    })),
  }
}

export const CodeDiffPanel = memo(function CodeDiffPanel({
  sessionId,
  visible,
  isCloud = false,
  repo,
  onSelectRepo,
}: {
  sessionId: string
  visible: boolean
  isCloud?: boolean
  repo?: string
  onSelectRepo: (repo: string) => void
}) {
  const source = useCodeDiffSource(sessionId, visible, isCloud, repo)
  const { expanded, toggle } = useAutoExpandFirst(source.resetKey, source.files[0]?.key ?? '')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <FolderGit2 size={15} className="shrink-0 text-ink-3" aria-hidden />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="truncate text-[12px] text-ink-2">{source.title}</p>
          <p className="truncate text-[11px] text-ink-3" title={source.subtitleTitle}>{source.subtitle}</p>
        </div>
        {source.summary ? (
          <span className="hidden shrink-0 font-mono text-[11px] text-ink-3 tabular-nums sm:inline">{source.summary}</span>
        ) : null}
      </div>
      {source.repos.length > 1 ? (
        <div role="group" aria-label="Filter changes by repository" className="flex shrink-0 flex-wrap gap-1 border-b border-border px-3 py-2">
          {source.repos.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === source.selectedRepo}
              onClick={() => onSelectRepo(name)}
              className="min-h-8 min-w-0 max-w-full cursor-pointer truncate rounded-full bg-surface px-2.5 text-[12px] text-ink-2 hover:bg-surface-2 aria-pressed:bg-primary-soft aria-pressed:text-primary"
              title={name}
            >
              {name}
            </button>
          ))}
        </div>
      ) : null}
      <div className="scrollbar-quiet min-h-0 flex-1 overflow-y-auto">
        {source.error ? (
          <div className="space-y-2 px-3 py-4 text-[12px] text-danger">
            <p>{source.error.message}</p>
            <button type="button" onClick={source.error.onRetry} className="inline-flex cursor-pointer items-center gap-1.5 hover:underline">
              <RefreshCw size={12} aria-hidden />
              {source.error.retryLabel}
            </button>
          </div>
        ) : source.loadingLabel ? (
          <div className="flex items-center gap-2 px-3 py-4 text-[12px] text-ink-3">
            <LoaderCircle size={13} className="animate-spin" aria-hidden />
            {source.loadingLabel}
          </div>
        ) : source.emptyMessage ? (
          <div className="px-3 py-4 text-[12px] text-ink-3">{source.emptyMessage}</div>
        ) : (
          source.files.map((file) => {
            const open = Boolean(expanded[file.key])
            return (
              <section key={file.key} className="border-t border-border first:border-t-0">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(file.key)}
                  className={`flex min-h-10 w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-surface-2 ${
                    open ? 'bg-surface-2/70' : 'bg-surface'
                  }`}
                >
                  <ChevronDown
                    size={13}
                    className={`shrink-0 text-ink-3 transition-transform duration-200 ease-out ${open ? '' : '-rotate-90'}`}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink-2" title={file.path}>
                    {file.label}
                  </span>
                  {file.badge}
                  {file.meta}
                </button>
                {open ? (
                  file.binary ? (
                    <div className="border-t border-border">
                      <DiffView patch="" path={file.path} binary />
                    </div>
                  ) : (
                    <FileDiffBody sessionId={sessionId} file={file.file} visible={visible} base={source.base} repo={source.selector} cloud={isCloud} />
                  )
                ) : null}
              </section>
            )
          })
        )}
      </div>
    </div>
  )
})

function useAutoExpandFirst(resetKey: string, firstKey: string) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  useEffect(() => setExpanded({}), [resetKey])
  useEffect(() => {
    if (!firstKey) return
    setExpanded((current) => (Object.keys(current).length ? current : { [firstKey]: true }))
  }, [firstKey])
  const toggle = (key: string) => setExpanded((current) => ({ ...current, [key]: !current[key] }))
  return { expanded, toggle }
}

function DiffBodyFrame({ pending, error, children }: { pending: boolean; error: Error | null; children: ReactNode }) {
  if (pending) {
    return (
      <div className="flex items-center gap-2 border-t border-border px-3 py-3 text-[12px] text-ink-3">
        <LoaderCircle size={13} className="animate-spin" aria-hidden />
        Loading diff…
      </div>
    )
  }
  if (error) {
    return (
      <p className="border-t border-border px-3 py-3 text-[12px] text-danger">
        Couldn&apos;t load the diff: {error.message}
      </p>
    )
  }
  return <div className="border-t border-border">{children}</div>
}

function FileDiffBody({ sessionId, file, visible, base, repo, cloud }: {
  sessionId: string
  file: ThreadChangedFile
  visible: boolean
  base?: string
  repo?: string
  cloud: boolean
}) {
  const diff = useQuery({ ...sessionRepoFileDiffQuery(sessionId, file, base, repo, cloud), enabled: visible })
  const data = diff.data
  return (
    <DiffBodyFrame pending={diff.isPending} error={diff.error}>
      {data && data.available !== false && data.patch !== undefined ? (
        <DiffView patch={data.patch} path={data.path || file.path} binary={data.binary} truncated={data.truncated} />
      ) : data?.previews.length ? data.previews.map((entry, index) => (
        <div key={`${entry.source}:${entry.path}:${index}`} className={index > 0 ? 'border-t border-border' : ''}>
          {entry.patch ? <DiffView patch={entry.patch} path={entry.path || file.path} />
            : entry.content ? <div className="overflow-x-auto bg-bg/45 px-3 py-2.5 font-mono text-[12px] leading-[1.55] text-ink-2 select-text"><pre className="whitespace-pre">{entry.content}</pre></div>
              : <p className="px-3 py-3 text-[12px] italic text-ink-3">{entry.status === 'workspace_deleted' ? 'Deleted in the workspace.' : 'No patch available for this file.'}</p>}
        </div>
      )) : <p className="px-3 py-3 text-[12px] italic text-ink-3">No diff preview available.</p>}
    </DiffBodyFrame>
  )
}

function shortRef(value: string): string {
  return value.length > 18 && /^[a-f0-9]+$/i.test(value) ? value.slice(0, 7) : value
}
