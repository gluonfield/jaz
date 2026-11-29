import { queryOptions } from '@tanstack/react-query'
import type { RepoChangeSummary, RepoFilePatch as ThreadFilePatch, RepoStatus } from '@/lib/api/canonicalThreadTypes'
import { threadReadPath } from '@/lib/api/canonicalThreads'
import { get } from '@/lib/api/client'
import type { CloudThreadRepoStatus } from '@/lib/api/cloudThreadRepos'
import { fileKey, type RepoFileChange, type RepoInfo } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

type ThreadRepoStatus = RepoInfo & Omit<RepoStatus, 'repos'> & { repos?: CloudThreadRepoStatus[] }
type LegacyChange = { path: string; status: string; source: string; additions?: number; deletions?: number }
type ThreadRepoChanges = RepoChangeSummary & { changes?: LegacyChange[]; base_branch?: string; branch?: string }
type Preview = { path: string; source: string; status: string; patch?: string; content?: string }
type ThreadRepoPatch = ThreadFilePatch & { diffs?: Preview[] }

export type ThreadChangedFile = Omit<RepoFileChange, 'status'> & { status: string; source?: string }

function repoPath(id: string, suffix: string, cloud: boolean): string {
  return threadReadPath(id, '/repo' + suffix, 'git_diff', cloud)
}

export function sessionRepoQuery(id: string, cloud = false) {
  return queryOptions<ThreadRepoStatus>({
    queryKey: cloud ? [...keys.cloudThreadRepo(id), 'status'] : keys.sessionRepo(id),
    queryFn: async ({ signal }) => {
      const status = await get<ThreadRepoStatus>(repoPath(id, '', cloud), { signal })
      const repos = status.repos ?? (status.attached && status.repo ? [{ ...status, repo: status.repo }] : [])
      return { ...status, repos }
    },
    staleTime: 15_000,
    refetchInterval: 30_000,
  })
}

function legacyFile(change: LegacyChange): ThreadChangedFile {
  return {
    path: change.path,
    status: change.status === 'removed' ? 'deleted' : change.status === 'changed' ? 'modified' : change.status,
    added: change.additions ?? 0,
    deleted: change.deletions ?? 0,
    source: change.source,
  }
}

export function sessionRepoChangesQuery(id: string, repo = '', cloud = false) {
  return queryOptions({
    queryKey: cloud ? [...keys.cloudThreadRepoChanges(id, repo), 'summary'] : keys.sessionRepoChanges(id),
    queryFn: async ({ signal }) => {
      const query = repo ? `?${new URLSearchParams({ repo })}` : ''
      const data = await get<ThreadRepoChanges>(repoPath(id, '/changes', cloud) + query, { signal })
      const legacy = data.changes ?? []
      const files: ThreadChangedFile[] = data.files?.map((file, index) => ({
        ...file,
        source: legacy[index]?.path === file.path ? legacy[index]?.source : undefined,
      })) ?? legacy.map(legacyFile)
      return {
        ...data,
        files,
        total_added: data.total_added ?? files.reduce((total, file) => total + file.added, 0),
        total_deleted: data.total_deleted ?? files.reduce((total, file) => total + file.deleted, 0),
      }
    },
    staleTime: 30_000,
  })
}

export function sessionRepoFileDiffQuery(id: string, file: ThreadChangedFile, base = '', repo = '', cloud = false) {
  const baseKey = cloud ? keys.cloudThreadRepoDiff(id, repo, file.path) : keys.sessionRepoDiff(id, fileKey(file), base, file.old_path ?? '')
  return queryOptions({
    queryKey: [...baseKey, base, file.old_path, file.status],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams()
      if (repo) params.set('repo', repo)
      params.set('path', file.path)
      if (file.old_path) params.set('old_path', file.old_path)
      if (file.status === 'untracked') params.set('untracked', '1')
      if (base) params.set('base', base)
      const data = await get<ThreadRepoPatch>(`${repoPath(id, '/diff', cloud)}?${params}`, { signal })
      const previews = data.available === false || data.patch === undefined ? data.diffs ?? [] : []
      return { ...data, previews }
    },
    staleTime: 30_000,
  })
}
