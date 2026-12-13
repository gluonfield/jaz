import { useQuery } from '@tanstack/react-query'
import { Check, Folder, FolderGit2, Plus, X } from 'lucide-react'
import { useState } from 'react'
import { Section } from '@/components/environments/EnvironmentParts'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import type { EditedProject, ProjectFolderInput, WorktreeMode } from '@/lib/api/projects'
import { useCloudMachinesQuery } from '@/lib/hooks/useCloudCatalogQueries'
import { useThisDeviceId } from '@/lib/hooks/useThisDevice'
import { addFolder, defaultFolder, folderName, isOnDevice, makeDefault, removeFolder } from '@/lib/projectFolders'
import { FolderBrowserDialog } from './FolderBrowserDialog'

// Agents cannot move into a worktree mid-chat, so lazy and always both give
// each chat its own worktree from the start.
const WORKTREE_MODES: { value: WorktreeMode; label: string; description: string }[] = [
  { value: 'lazy', label: 'Worktree by default', description: 'Start chats on a separate branch of this folder' },
  { value: 'off', label: 'Edit in place by default', description: 'Start chats in this checkout' },
]

function FolderLabel({ folder }: { folder: ProjectFolderInput }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[13px] text-ink">{folderName(folder)}</span>
      <span className="block truncate text-[12px] text-ink-3" title={folder.path}>{folder.path}</span>
    </span>
  )
}

// This computer's folders are edited here; folders on the owner's other
// computers are listed so saving keeps them.
export function ProjectFoldersSection({ folders, onChange }: {
  folders: ProjectFolderInput[]
  onChange: (folders: ProjectFolderInput[]) => void
}) {
  const device = useThisDeviceId()
  const [browsing, setBrowsing] = useState(false)
  const elsewhere = folders.some((folder) => !isOnDevice(folder, device))
  const machines = useQuery({ ...useCloudMachinesQuery(), enabled: elsewhere })
  const machineName = (id = '') => machines.data?.find((machine) => machine.device_id === id)?.display_name || 'another computer'
  if (!device && !folders.length) return null

  return (
    <Section
      title="Folders"
      action={device ? (
        <Button variant="ghost" size="sm" onClick={() => setBrowsing(true)}>
          <Plus size={13} />
          Add folder
        </Button>
      ) : null}
    >
      {folders.length ? (
        <div role="radiogroup" aria-label="Default folder" className="rounded-card bg-surface">
          {folders.map((folder) => {
            const here = device !== undefined && isOnDevice(folder, device)
            return (
              <div key={folder.id ?? folder.path} className="group/folder flex min-h-12 items-center gap-2.5 border-t border-border py-1.5 pr-1.5 pl-3 first:border-t-0">
                <button
                  type="button"
                  role="radio"
                  aria-checked={folder.is_default}
                  aria-label={`Make ${folderName(folder)} the default folder`}
                  disabled={!here}
                  onClick={() => onChange(makeDefault(folders, folder))}
                  className={`grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-full transition-colors duration-150 disabled:cursor-default disabled:opacity-50 ${
                    folder.is_default ? 'bg-primary text-on-primary' : 'ring-1 ring-ink/20 ring-inset enabled:hover:ring-ink/40'
                  }`}
                >
                  {folder.is_default ? <Check size={11} strokeWidth={3} /> : null}
                </button>
                <FolderLabel folder={folder} />
                {!here ? (
                  <span className="shrink-0 pr-1.5 text-[12px] text-ink-3">On {machineName(folder.device_id)}</span>
                ) : (
                  <>
                    {folder.worktree_mode ? (
                      <div className="flex shrink-0">
                        <Select
                          variant="plain"
                          aria-label={`Worktree for ${folderName(folder)}`}
                          value={folder.worktree_mode === 'off' ? 'off' : 'lazy'}
                          options={WORKTREE_MODES}
                          onChange={(mode) => onChange(folders.map((item) => (item === folder ? { ...item, worktree_mode: mode as WorktreeMode } : item)))}
                        />
                      </div>
                    ) : null}
                    <button
                      type="button"
                      aria-label={`Remove ${folderName(folder)}`}
                      onClick={() => onChange(removeFolder(folders, folder))}
                      className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-control text-ink-3 opacity-0 transition-[background-color,color,opacity] duration-150 hover:bg-ink/[0.06] hover:text-ink focus-visible:opacity-100 group-hover/folder:opacity-100 max-sm:opacity-100"
                    >
                      <X size={13} />
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
      ) : null}
      {folders.length ? <p className="mt-2 text-[12px] text-ink-3">New chats start in the default folder and can use the others.</p> : null}
      {browsing && device ? (
        <FolderBrowserDialog initialPath={defaultFolder(folders, device)?.path ?? ''} onChoose={(path) => onChange(addFolder(folders, device, path))} onClose={() => setBrowsing(false)} />
      ) : null}
    </Section>
  )
}

// One quiet line under the project's name: where its chats work.
export function ProjectSourcesLine({ project, onEdit }: { project: EditedProject; onEdit: () => void }) {
  const device = useThisDeviceId()
  const all = project.local_folders ?? []
  const repos = project.repos ?? []
  const chosen = defaultFolder(all, device)
  const folders = chosen ? [chosen, ...all.filter((folder) => folder !== chosen && isOnDevice(folder, device))] : []
  if (!folders.length && !repos.length) return null
  return (
    <button
      type="button"
      onClick={onEdit}
      className="mt-2 flex max-w-full cursor-pointer items-center gap-4 text-[12px] text-ink-3 transition-colors duration-150 hover:text-ink"
    >
      {folders.length ? (
        <span className="flex min-w-0 items-center gap-1.5" title={folders.map((folder) => folder.path).join('\n')}>
          <Folder size={12} className="shrink-0" />
          <span className="truncate">{folders.map(folderName).join(', ')}</span>
        </span>
      ) : null}
      {repos.length ? (
        <span className="flex min-w-0 items-center gap-1.5" title={repos.map(({ repo }) => repo).join('\n')}>
          <FolderGit2 size={12} className="shrink-0" />
          <span className="truncate">{repos.map(({ repo }) => repo.split('/').at(-1)).join(', ')}</span>
        </span>
      ) : null}
    </button>
  )
}
