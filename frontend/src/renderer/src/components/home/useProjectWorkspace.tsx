import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Checkbox } from '@/components/ui/Checkbox'
import { projectFoldersQuery } from '@/lib/api/projects'
import { listFilesystemDirs } from '@/lib/api/sessions'
import { keys } from '@/lib/query/keys'

export function useProjectWorkspace(workspaceID: string, projectId: string, disabled: boolean) {
  const [useWorktree, setUseWorktree] = useState(true)
  const bindings = useQuery({ ...projectFoldersQuery(workspaceID), enabled: Boolean(projectId) })
  const directory = projectId ? bindings.data?.[projectId] ?? '' : ''
  const folder = useQuery({
    queryKey: keys.filesystemDirs(directory),
    queryFn: () => listFilesystemDirs(directory),
    enabled: directory !== '',
    staleTime: 30_000,
    retry: false,
  })
  const folderError = directory !== '' && folder.isError
  const git = directory !== '' && folder.data?.git === true
  const retry = projectId && bindings.isLoadingError ? bindings.refetch : folderError ? folder.refetch : undefined
  const revision = folder.data?.revision
  const source = revision?.branch || revision?.head
    ? [revision.branch || 'HEAD', revision.head?.slice(0, 7)].filter(Boolean).join(' · ')
    : 'source unknown'

  return {
    directory,
    ready: (!projectId || bindings.data !== undefined) && (!directory || !useWorktree || folder.isSuccess),
    worktree: git && useWorktree,
    controls: (
      <>
        {git || folderError ? (
          <label
            className={`flex h-8 shrink-0 items-center gap-2 px-2 text-[13px] text-ink-2 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}
            title={`Run in a separate Git worktree from ${source}. Uncommitted changes stay in the current checkout.\n${directory}`}
          >
            <Checkbox checked={useWorktree} onChange={setUseWorktree} disabled={disabled} aria-label="Run on a git worktree" />
            Worktree
          </label>
        ) : null}
        {retry ? (
          <button type="button" disabled={disabled} onClick={() => void retry()} className="px-2 text-[12px] text-danger">Retry project check</button>
        ) : null}
      </>
    ),
  }
}
