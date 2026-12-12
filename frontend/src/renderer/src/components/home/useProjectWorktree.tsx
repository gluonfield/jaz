import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { ProjectLocalFolder } from '@/lib/api/projects'
import { filesystemDirsQuery } from '@/lib/api/sessions'

export function useProjectWorktree(folder: ProjectLocalFolder | undefined, disabled: boolean) {
  const [choice, setChoice] = useState<{ folderId: string; checked: boolean }>()
  const path = folder?.path ?? ''
  const source = useQuery({
    ...filesystemDirsQuery(path),
    enabled: path !== '',
    staleTime: 30_000,
  })
  if (!folder || !source.data?.git) return { worktree: undefined, control: null }

  const worktree = choice?.folderId === folder.id ? choice.checked : folder.worktree_mode !== 'off'
  return {
    worktree,
    control: (
      <label className="flex h-8 shrink-0 items-center gap-1.5 px-2 text-[12px] text-ink-2" title="Run this thread in a separate Git worktree for its starting folder">
        <input
          type="checkbox"
          checked={worktree}
          disabled={disabled}
          onChange={(event) => setChoice({ folderId: folder.id, checked: event.target.checked })}
        />
        Worktree
      </label>
    ),
  }
}
