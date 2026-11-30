import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  ExternalLink,
  FileSearch,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestArrow,
  type LucideIcon,
  LoaderCircle,
  Minimize2,
  RefreshCw,
  Search,
} from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useToast } from '@/components/ui/toast'
import { isCloudApiSession } from '@/lib/api/client'
import { compactSession, sessionQuery, setSessionArchived, setSessionMCPDiscovery } from '@/lib/api/sessions'
import { skillsQuery, type SkillInfo } from '@/lib/api/skills'
import type { QueuedAction, RepoInfo, Session } from '@/lib/api/types'
import { writeClipboard } from '@/lib/clipboard'
import type { ProviderSubagentView } from '@/lib/providerSubagents'
import type { SendMessageHandler } from '@/lib/sendMessage'
import type { SpawnedThreadView } from '@/lib/spawnedThreads'
import { taskStepState, type TaskSurface } from '@/lib/taskSurface'
import { modalDialogOpen } from '@/lib/dom/modal'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { keys } from '@/lib/query/keys'
import { SidePanelShell } from './SidePanelShell'
import { encodeMention } from './mentionCodec'
import { OverviewDisclosureSection, OverviewRuns, SectionHeader } from './OverviewRuns'
import { TaskStepIcon } from './TaskStepIcon'
import { CloudGitSection } from './CloudGitSection'
import { useRepoActions } from './useRepoActions'
import { RepoStatus } from './RepoStatus'

export function OverviewPanel({
  session,
  progress,
  subagents,
  spawnedThreads,
  working,
  onSend,
  onQueuePrompt,
  onQueueAction,
  onOpenDiff,
}: {
  session: Session
  progress?: TaskSurface
  subagents: ProviderSubagentView[]
  spawnedThreads: SpawnedThreadView[]
  working: boolean
  onSend: SendMessageHandler
  onQueuePrompt: SendMessageHandler
  onQueueAction: (action: QueuedAction, label: string) => Promise<void>
  onOpenDiff?: (repo: string) => void
}) {
  const isCloudSession = session.backend === 'cloud' || isCloudApiSession()
  const repo = useRepoActions(session)
  const showGit = !isCloudSession && Boolean(repo.cwd && (repo.info?.git || repo.info?.worktree_missing || repo.error))
  return (
    <SidePanelShell scroll className="gap-6 px-4 py-4">
      <OverviewRuns threads={spawnedThreads} subagents={subagents} />
      {progress ? <ProgressSection progress={progress} working={working} /> : null}
      {isCloudSession ? (
        <CloudGitSection session={session} onOpenDiff={onOpenDiff} />
      ) : showGit ? (
        <GitSection repo={repo} onQueueAction={onQueueAction} />
      ) : null}
      <ManageSection
        session={session}
        repo={repo}
        working={working}
        onSend={onSend}
        onQueuePrompt={onQueuePrompt}
        onQueueAction={onQueueAction}
      />
    </SidePanelShell>
  )
}

function ActionRow({
  icon: Icon,
  onClick,
  onQueue,
  disabled,
  queueDisabled,
  hint,
  queueHint,
  spin,
  children,
}: {
  icon: LucideIcon
  onClick: () => void
  onQueue?: () => void
  disabled?: boolean
  queueDisabled?: boolean
  hint?: string
  queueHint?: string
  spin?: boolean
  children: ReactNode
}) {
  const [queueHovered, setQueueHovered] = useState(false)
  useWindowEvent(
    'keydown',
    (event) => {
      const target = event.target
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.key !== 'q' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        modalDialogOpen() ||
        (target instanceof HTMLElement &&
          (target.isContentEditable || target.matches('input, textarea, select')))
      ) {
        return
      }
      event.preventDefault()
      onQueue?.()
    },
    Boolean(onQueue && queueHovered && !queueDisabled),
  )
  const content = (
    <>
      <Icon size={13} className={`shrink-0 text-ink-3 ${spin ? 'animate-spin' : ''}`} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </>
  )
  if (!onQueue) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={hint}
        className="flex h-7 w-full items-center gap-2 rounded-full px-2.5 text-left text-[13px] text-ink-2 transition-colors duration-150 enabled:cursor-pointer enabled:hover:bg-surface-2 enabled:hover:text-ink disabled:opacity-50"
      >
        {content}
      </button>
    )
  }
  return (
    <div
      onMouseEnter={() => setQueueHovered(true)}
      onMouseLeave={() => setQueueHovered(false)}
      className="group/action-row flex h-7 w-full items-center rounded-full text-[13px] text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink focus-within:bg-surface-2 focus-within:text-ink"
    >
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={hint}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-full pl-2.5 text-left enabled:cursor-pointer disabled:opacity-50"
      >
        {content}
      </button>
      <button
        type="button"
        aria-label={`Queue ${stringChildren(children)}`}
        title={queueHint ?? `Queue ${stringChildren(children)}`}
        disabled={queueDisabled}
        onClick={onQueue}
        className="mr-1 grid h-5 w-7 shrink-0 scale-90 cursor-pointer place-items-center rounded-[6px] bg-bg text-[10px] font-semibold text-ink-3 opacity-0 shadow-sm ring-1 ring-border/70 transition-[opacity,transform,background-color,color] duration-150 group-hover/action-row:scale-100 group-hover/action-row:opacity-100 hover:bg-primary-soft hover:text-primary focus-visible:scale-100 focus-visible:opacity-100 active:scale-[0.96] disabled:cursor-default disabled:hover:bg-bg disabled:hover:text-ink-3"
      >
        Q
      </button>
    </div>
  )
}

function stringChildren(children: ReactNode): string {
  return typeof children === 'string' ? children : 'action'
}

function ProgressSection({ progress, working }: { progress: TaskSurface; working: boolean }) {
  const [open, setOpen] = useState(true)
  const entries = progress.entries ?? []
  const states = entries.map(taskStepState)
  const showSteps = states.some(Boolean)
  const completedCount = states.filter((state) => state === 'completed').length
  return (
    <OverviewDisclosureSection
      title={progress.title}
      meta={showSteps ? `${completedCount}/${entries.length}` : undefined}
      open={open}
      onToggle={() => setOpen((value) => !value)}
    >
      {entries.length ? (
        <ul className="mt-2.5 flex flex-col gap-2">
          {entries.map((entry, index) => {
            const state = states[index]
            return (
              <li
                key={`${entry.content}-${index}`}
                className="flex min-w-0 items-start gap-2 text-[13px] leading-snug text-ink-2"
              >
                {showSteps ? (
                  <span className="mt-[2px] shrink-0" title={state}>
                    <TaskStepIcon state={state ?? 'pending'} animate={working} />
                  </span>
                ) : null}
                <span className={`min-w-0 flex-1 ${state === 'completed' ? 'opacity-50' : ''}`}>
                  {entry.content}
                </span>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="mt-2.5 text-[12px] italic text-ink-3">(no steps provided)</p>
      )}
    </OverviewDisclosureSection>
  )
}

function ManageSection({
  session,
  repo,
  working,
  onSend,
  onQueuePrompt,
  onQueueAction,
}: {
  session: Session
  repo: ReturnType<typeof useRepoActions>
  working: boolean
  onSend: SendMessageHandler
  onQueuePrompt: SendMessageHandler
  onQueueAction: (action: QueuedAction, label: string) => Promise<void>
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const info = repo.info
  const showCodeReview = canReviewSession(info)
  const showCompact = canCompactSession(session)
  const skills = useQuery({ ...skillsQuery(), enabled: showCodeReview })
  const compact = useMutation({
    mutationFn: () => compactSession(session.id),
    onSuccess: () => toast('Compaction started'),
    onError: (error: Error) => toast(`Couldn't compact: ${error.message}`, 'danger'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: keys.session(session.id) })
      queryClient.invalidateQueries({ queryKey: keys.sessionMessages(session.id) })
      queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
      queryClient.invalidateQueries({ queryKey: keys.usage })
    },
  })
  const mcpSession = useQuery({ ...sessionQuery(session.id), enabled: Boolean(session.actions?.mcp_tool_search) })
  const deferredMCP = (mcpSession.data ?? session).runtime_ref?.deferred_mcp_tools === true
  const mcpDiscovery = useMutation({
    mutationFn: (deferred: boolean) => setSessionMCPDiscovery(session.id, deferred),
    onSuccess: (_, deferred) => {
      toast(deferred ? 'MCP tool search enabled for this thread' : 'Native MCP tools enabled for this thread')
      return queryClient.invalidateQueries({ queryKey: keys.session(session.id) })
    },
    onError: (error: Error) => toast(`Couldn't change MCP tool discovery: ${error.message}`, 'danger'),
  })
  const archive = useMutation({
    mutationFn: (archived: boolean) => setSessionArchived(session.id, archived),
    onSuccess: (_, archived) => toast(archived ? 'Archived thread' : 'Restored thread'),
    onError: (error: Error, archived) =>
      toast(`Couldn't ${archived ? 'archive' : 'restore'}: ${error.message}`, 'danger'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: keys.session(session.id) })
      queryClient.invalidateQueries({ queryKey: keys.sessionMessages(session.id) })
      queryClient.invalidateQueries({ queryKey: keys.sidebarSessions })
      queryClient.invalidateQueries({ queryKey: keys.archivedSessions })
    },
  })
  const queueAction = (action: QueuedAction, label: string) => {
    void onQueueAction(action, label).catch(() => undefined)
  }
  const sendCodeReview = async (queued = false) => {
    let catalog = skills.data ?? []
    let skill = catalog.find((candidate) => candidate.name === CODE_REVIEW_SKILL)
    if (!skill) {
      catalog = (await skills.refetch()).data ?? catalog
      skill = catalog.find((candidate) => candidate.name === CODE_REVIEW_SKILL)
    }
    if (!skill) {
      toast(`Couldn't find skill: ${CODE_REVIEW_SKILL}`, 'danger')
      return
    }
    try {
      if (queued) {
        await onQueuePrompt(codeReviewPrompt(skill))
      } else {
        await onSend(codeReviewPrompt(skill))
      }
    } catch {
      return
    }
  }

  return (
    <section className="flex flex-col gap-0.5">
      <div className="mb-1.5">
        <SectionHeader>Manage</SectionHeader>
      </div>
      {showCodeReview ? (
        <ActionRow
          icon={skills.isFetching ? LoaderCircle : FileSearch}
          spin={skills.isFetching}
          disabled={repo.busy !== null || skills.isFetching}
          hint="Review this session's code changes"
          onClick={() => void sendCodeReview()}
          onQueue={() => void sendCodeReview(true)}
          queueDisabled={skills.isFetching}
          queueHint="Queue Code Review"
        >
          Code Review
        </ActionRow>
      ) : null}
      {showCompact ? (
        <ActionRow
          icon={compact.isPending ? LoaderCircle : Minimize2}
          spin={compact.isPending}
          disabled={working || compact.isPending}
          hint="Compact this thread's context"
          onClick={() => compact.mutate()}
          onQueue={() => queueAction('compact', 'Compact')}
          queueDisabled={compact.isPending}
          queueHint="Queue Compact"
        >
          {compact.isPending ? 'Compacting…' : 'Compact'}
        </ActionRow>
      ) : null}
      {session.actions?.mcp_tool_search ? (
        <ActionRow
          icon={mcpDiscovery.isPending ? LoaderCircle : Search}
          spin={mcpDiscovery.isPending}
          disabled={working || mcpDiscovery.isPending}
          hint={deferredMCP ? 'Use Antigravity’s native tool discovery' : 'Use Jaz to find and run connected MCP tools on demand'}
          onClick={() => mcpDiscovery.mutate(!deferredMCP)}
        >
          {deferredMCP ? 'Use native MCP tools' : 'Enable MCP tool search'}
        </ActionRow>
      ) : null}
      <ActionRow
        icon={archive.isPending ? LoaderCircle : session.archived ? ArchiveRestore : Archive}
        spin={archive.isPending}
        disabled={archive.isPending}
        hint={session.archived ? 'Restores this thread and its children' : 'Archives this thread and its children'}
        onClick={() => archive.mutate(!session.archived)}
        onQueue={() =>
          queueAction(
            session.archived ? 'unarchive' : 'archive',
            session.archived ? 'Unarchive thread' : 'Archive thread',
          )
        }
        queueDisabled={archive.isPending}
        queueHint={session.archived ? 'Queue Unarchive thread' : 'Queue Archive thread'}
      >
        {session.archived ? 'Unarchive thread' : 'Archive thread'}
      </ActionRow>
    </section>
  )
}

function canCompactSession(session: Session): boolean {
  return Boolean(session.actions?.compact)
}

function canMergeIntoMain(info: RepoInfo | undefined): boolean {
  return Boolean(info?.is_worktree && info.main_branch && (info.dirty !== false || info.ahead !== 0))
}

function canReviewSession(info: RepoInfo | undefined): boolean {
  if (!info?.git || info.worktree_missing) return false
  return Boolean(info.dirty || info.needs_push || canMergeIntoMain(info) || branchHasCommits(info))
}

function branchHasCommits(info: RepoInfo): boolean {
  return Boolean(info.branch && info.default_branch && info.branch !== info.default_branch && info.no_commits === false)
}

const CODE_REVIEW_SKILL = 'thermo-nuclear-code-quality-review'

function codeReviewPrompt(skill: SkillInfo): string {
  return encodeMention('$', skill.name, skill.path)
}

function GitSection({
  repo,
  onQueueAction,
}: {
  repo: ReturnType<typeof useRepoActions>
  onQueueAction: (action: QueuedAction, label: string) => Promise<void>
}) {
  const { info, busy, web, branch, branchPath } = repo
  const branchLabel = branch || 'detached'
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reduceMotion = useReducedMotion()
  const queueAction = (action: QueuedAction, label: string) => {
    void onQueueAction(action, label).catch(() => undefined)
  }

  useEffect(() => {
    setCopied(false)
  }, [branchLabel])

  useEffect(() => () => {
    if (copiedTimer.current) clearTimeout(copiedTimer.current)
  }, [])

  if (repo.error) return (
    <section className="flex flex-col gap-1">
      <SectionHeader>Git</SectionHeader>
      <p className="px-2.5 text-[12px] leading-snug text-danger">Git status unavailable. Merge and push status could not be checked.</p>
      <ActionRow icon={RefreshCw} onClick={repo.refetch}>Retry Git status</ActionRow>
    </section>
  )
  if (!info) return null
  if (info.worktree_missing) {
    return (
      <section className="flex flex-col gap-0.5">
        <div className="mb-1.5">
          <SectionHeader>Worktree</SectionHeader>
        </div>
        <div className="flex h-7 items-center gap-2 px-2.5 text-[13px] text-ink-2">
          <GitBranch size={13} className="shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
            {info.worktree_branch || branch || 'removed'}
          </span>
        </div>
        <p className="px-2.5 py-1 text-[12px] leading-snug text-ink-3">Worktree removed to save space.</p>
        <ActionRow
          icon={busy === 'restore' ? LoaderCircle : ArchiveRestore}
          spin={busy === 'restore'}
          disabled={busy !== null || !info.worktree_restorable}
          hint={info.worktree_restorable ? 'Restores the saved session branch' : 'Saved branch is unavailable'}
          onClick={() => void repo.restore()}
          onQueue={() => queueAction('repo/restore-worktree', 'Restore worktree')}
          queueDisabled={busy !== null || !info.worktree_restorable}
          queueHint="Queue Restore worktree"
        >
          {busy === 'restore' ? 'Restoring…' : 'Restore worktree'}
        </ActionRow>
      </section>
    )
  }

  const copyBranch = async () => {
    if (!(await writeClipboard(branchLabel))) return
    if (copiedTimer.current) clearTimeout(copiedTimer.current)
    setCopied(true)
    copiedTimer.current = setTimeout(() => setCopied(false), 1500)
  }
  return (
    <>
      <section className="flex flex-col gap-0.5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <SectionHeader>Git</SectionHeader>
          {web ? (
            <span className="min-w-0 truncate text-[11px] text-ink-3">
              {info.owner}/{info.repo}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={copied ? `Copied branch name ${branchLabel}` : `Copy branch name ${branchLabel}`}
          title={[copied ? 'Copied' : 'Copy branch name', repo.cwd, info.head].filter(Boolean).join('\n')}
          onClick={() => void copyBranch()}
          className="group flex h-7 w-full cursor-pointer items-center gap-2 rounded-full px-2.5 text-left text-[13px] text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink"
        >
          <GitBranch size={13} className="shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{branchLabel}</span>
          <span className="grid size-3 shrink-0 place-items-center">
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                key={copied ? 'copied' : 'copy'}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.25, filter: 'blur(4px)' }}
                animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1, filter: 'blur(0px)' }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.25, filter: 'blur(4px)' }}
                transition={reduceMotion ? { duration: 0.12 } : { type: 'spring', duration: 0.3, bounce: 0 }}
                className="grid size-3 place-items-center"
              >
                {copied ? (
                  <Check size={12} className="text-primary" />
                ) : (
                  <Copy size={12} className="text-ink-3 opacity-70 transition-opacity group-hover:opacity-100" />
                )}
              </motion.span>
            </AnimatePresence>
          </span>
        </button>
        <RepoStatus info={info} />
        {info.dirty ? (
          <ActionRow
            icon={busy === 'commit' ? LoaderCircle : Check}
            spin={busy === 'commit'}
            disabled={busy !== null}
            hint="Commits everything, message from the session title"
            onClick={() => void repo.commit()}
            onQueue={() => queueAction('repo/commit', 'Commit changes')}
            queueDisabled={busy !== null}
            queueHint="Queue Commit changes"
          >
            {busy === 'commit' ? 'Committing…' : 'Commit changes'}
          </ActionRow>
        ) : null}
        {/* One step at a time: commit first, then push what was committed. */}
        {info.dirty === false && info.needs_push ? (
          <ActionRow
            icon={busy === 'push' ? LoaderCircle : ArrowUpFromLine}
            spin={busy === 'push'}
            disabled={busy !== null}
            onClick={() => void repo.push()}
            onQueue={() => queueAction('repo/push', 'Push branch')}
            queueDisabled={busy !== null}
            queueHint="Queue Push branch"
          >
            {busy === 'push' ? 'Pushing…' : 'Push branch'}
          </ActionRow>
        ) : null}
        {info.is_worktree && info.main_branch && (info.behind ?? 0) > 0 ? (
          <ActionRow
            icon={busy === 'update' ? LoaderCircle : ArrowDownToLine}
            spin={busy === 'update'}
            disabled={busy !== null}
            hint={`Commits this session's work, then merges the latest ${info.main_branch} into this worktree`}
            onClick={() => void repo.update()}
            onQueue={() => queueAction('repo/merge-from-main', `Update from ${info.main_branch}`)}
            queueDisabled={busy !== null}
            queueHint={`Queue Update from ${info.main_branch}`}
          >
            {busy === 'update' ? 'Updating…' : `Update from ${info.main_branch}`}
          </ActionRow>
        ) : null}
        {canMergeIntoMain(info) ? (
          <ActionRow
            icon={busy === 'merge' ? LoaderCircle : GitMerge}
            spin={busy === 'merge'}
            disabled={busy !== null}
            hint={`Commits this branch's changes and merges into local ${info.main_branch}. Does not push or release.`}
            onClick={() => void repo.merge()}
            onQueue={() => queueAction('repo/merge', `Merge into ${info.main_branch}`)}
            queueDisabled={busy !== null}
            queueHint={`Queue Merge into ${info.main_branch}`}
          >
            {busy === 'merge' ? 'Merging…' : `Merge into ${info.main_branch}`}
          </ActionRow>
        ) : null}
      </section>

      <section className="flex flex-col gap-0.5">
        <div className="mb-1.5">
          <SectionHeader>GitHub</SectionHeader>
        </div>
        {web ? (
          <>
            <ActionRow
              icon={busy === 'pr' ? LoaderCircle : GitPullRequestArrow}
              spin={busy === 'pr'}
              disabled={repo.prDisabled || busy !== null}
              hint={repo.prHint}
              onClick={() => void repo.createPR()}
            >
              {busy === 'pr' ? 'Creating pull request…' : 'Create pull request'}
            </ActionRow>
            <ActionRow icon={GitPullRequest} disabled={busy !== null} onClick={() => repo.openUrl(`${web}/pulls`)}>
              Pull requests
            </ActionRow>
            {branch ? (
              <ActionRow
                icon={GitBranch}
                disabled={busy !== null}
                onClick={() => repo.openUrl(`${web}/tree/${branchPath}`)}
              >
                View branch
              </ActionRow>
            ) : null}
            <ActionRow icon={ExternalLink} disabled={busy !== null} onClick={() => repo.openUrl(web)}>
              Open repository
            </ActionRow>
          </>
        ) : (
          <p className="px-2.5 text-[12px] leading-snug text-ink-3">
            No GitHub remote configured.
            {info.remote_url ? (
              <span className="mt-1 block truncate font-mono text-[11px]">{info.remote_url}</span>
            ) : null}
          </p>
        )}
      </section>
    </>
  )
}
