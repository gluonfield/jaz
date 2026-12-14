import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  CheckCircle2,
  Clock,
  Folder,
  GitBranch,
  GitPullRequest,
  XCircle,
} from 'lucide-react'
import { useToast } from '@/components/ui/toast'
import { isCloudApiSession } from '@/lib/api/client'
import { openSafeGitHubUrl } from '@/lib/api/cloudGitHub'
import { useCloudThreadRepos } from '@/lib/api/cloudThreadRepos'
import { projectsQuery } from '@/lib/api/projects'
import type { Session } from '@/lib/api/types'
import { useHasCloud } from '@/lib/cloudSession'

export function CloudThreadControls({
  session,
  onOpenDiff,
  onOpenOverview,
}: {
  session: Session
  onOpenDiff?: (repo: string) => void
  onOpenOverview?: () => void
}) {
  const hasCloud = useHasCloud()
  const isCloudSession = session.backend === 'cloud' || isCloudApiSession()
  const toast = useToast()
  const spaces = useQuery({ ...projectsQuery, enabled: isCloudSession && hasCloud })
  const repoQuery = useCloudThreadRepos(session.id, isCloudSession && hasCloud)
  const repos = repoQuery.data ?? []
  if (!isCloudSession || (!session.space_id && !repos.length)) return null

  const spaceName = spaces.data?.find((space) => space.id === session.space_id)?.name ?? 'Project'
  const repoInfo = repos.length === 1 ? repos[0] : undefined
  const repoFull = repoInfo?.repo ?? ''
  const changedRepo = repos.find((repo) => repo.dirty || (repo.ahead ?? 0) > 0)
  const repoShort = repoFull ? (repoFull.split('/').at(-1) || repoFull) : ''
  const branch = repoInfo?.branch || repoInfo?.base_branch || ''
  const prUrl = repoInfo?.pr_url || ''
  const prNumber = repoInfo?.pr_number || 0
  const checks = repoInfo?.checks_status || ''

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {session.space_id ? (
        <Link
          to="/spaces/$spaceId"
          params={{ spaceId: session.space_id }}
          className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:text-ink"
          title={spaceName}
        >
          <Folder size={11} />
          <span className="max-w-[140px] truncate">{spaceName}</span>
        </Link>
      ) : null}

      {repos.length > 0 ? (
        <button
          type="button"
          onClick={() => {
            if (changedRepo && onOpenDiff) {
              onOpenDiff(changedRepo.repo)
            } else {
              onOpenOverview?.()
            }
          }}
          title={repos.map(({ repo }) => repo).join(', ')}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface hover:text-ink"
        >
          <GitBranch size={11} className="shrink-0 text-ink-3" />
          <span className="max-w-[150px] truncate font-mono text-[10.5px]">
            {repos.length > 1 ? `${repos.length} repositories` : branch ? `${repoShort}:${branch}` : repoShort}
          </span>
          {changedRepo && (!repoInfo || repoInfo.dirty) ? (
            <span className="size-1.5 shrink-0 rounded-full bg-running" aria-label={repoInfo ? 'Uncommitted changes' : 'Repository changes'} />
          ) : null}
          {(repoInfo?.ahead ?? 0) > 0 ? (
            <span className="font-mono text-[10px] text-ink-3 tabular-nums">↑{repoInfo?.ahead}</span>
          ) : null}
        </button>
      ) : null}

      {prUrl && prNumber > 0 ? (
        <button
          type="button"
          onClick={() => {
            try {
              openSafeGitHubUrl(prUrl)
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Invalid pull request URL', 'danger')
            }
          }}
          title={`Open PR #${prNumber}${repoInfo?.pr_state ? ` (${repoInfo.pr_state})` : ''}${checks ? ` · checks ${checks}` : ''}`}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2 ring-1 ring-border/70 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <GitPullRequest
            size={11}
            className={
              repoInfo?.pr_state === 'merged'
                ? 'text-primary'
                : repoInfo?.pr_state === 'closed'
                  ? 'text-ink-3'
                  : 'text-ok'
            }
          />
          <span className="font-mono text-[10.5px] tabular-nums">#{prNumber}</span>
          {checks === 'success' ? (
            <CheckCircle2 size={11} className="text-ok" aria-label="Checks passing" />
          ) : checks === 'failure' ? (
            <XCircle size={11} className="text-danger" aria-label="Checks failing" />
          ) : checks === 'pending' ? (
            <Clock size={11} className="text-running" aria-label="Checks pending" />
          ) : null}
        </button>
      ) : null}
    </div>
  )
}
