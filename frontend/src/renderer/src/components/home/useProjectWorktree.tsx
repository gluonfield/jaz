import { useQuery } from '@tanstack/react-query'
import { GitBranch } from 'lucide-react'
import { useState } from 'react'
import { SwitchRow } from '@/components/ui/Switch'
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
      <SwitchRow
        inline
        icon={<GitBranch size={13} className="shrink-0" />}
        label="Worktree"
        title="Run this thread in a separate Git worktree for its starting folder"
        checked={worktree ?? folder.default_worktree}
        disabled={disabled}
        onChange={(checked) => setChoice({ projectId, path, checked })}
      />
    ),
  }
}
