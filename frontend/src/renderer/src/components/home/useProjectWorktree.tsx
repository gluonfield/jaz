import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { projectStartFolderQuery } from '@/lib/api/projects'

export function useProjectWorktree(projectId: string, disabled: boolean) {
  const [choice, setChoice] = useState<{ projectId: string; path: string; checked: boolean }>()
  const { data: folder } = useQuery({ ...projectStartFolderQuery(projectId), enabled: projectId !== '' })
  const path = folder?.path ?? ''
  if (folder?.default_worktree === undefined) return { path, worktree: undefined, control: null }

  const worktree = choice?.projectId === projectId && choice.path === path ? choice.checked : undefined
  return {
    path,
    worktree,
    control: (
      <label className="flex h-8 shrink-0 items-center gap-1.5 px-2 text-[12px] text-ink-2" title="Run this thread in a separate Git worktree for its starting folder">
        <input
          type="checkbox"
          checked={worktree ?? folder.default_worktree}
          disabled={disabled}
          onChange={(event) => setChoice({ projectId, path, checked: event.target.checked })}
        />
        Worktree
      </label>
    ),
  }
}
