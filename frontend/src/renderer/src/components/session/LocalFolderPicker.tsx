import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Folder, FolderOpen, X } from 'lucide-react'
import { useState } from 'react'
import { CreateProjectDialog } from '@/components/projects/CreateProjectDialog'
import { MenuRow, Popover } from '@/components/ui/Popover'
import { useToast } from '@/components/ui/toast'
import { saveSpaceFolder } from '@/lib/api/spaceFolders'
import { keys } from '@/lib/query/keys'

export function LocalFolderPicker({ workspaceId, spaceId, value, disabled, placement, onChange }: {
  workspaceId: string
  spaceId: string
  value: string
  disabled?: boolean
  placement?: 'above' | 'below'
  onChange: (path: string) => void
}) {
  const client = useQueryClient()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState(false)
  const save = useMutation({
    mutationFn: async (path: string) => {
      if (spaceId) {
        const bindings = await saveSpaceFolder(workspaceId, spaceId, path)
        client.setQueryData(keys.cloudSpaceFolders(workspaceId), bindings)
      }
      onChange(path)
    },
    onError: (error) => toast(error.message, 'danger'),
  })
  const label = value.split(/[\\/]+/).filter(Boolean).at(-1) ?? value
  return (
    <>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        placement={placement}
        trigger={
          <button
            type="button"
            disabled={disabled || save.isPending}
            aria-label={value ? `Folder: ${value}` : 'Choose a folder'}
            aria-haspopup="menu"
            aria-expanded={open}
            title={value || 'Choose a folder'}
            onClick={() => setOpen(!open)}
            className="inline-flex h-7 min-w-0 max-w-[13rem] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-ink-2 transition-[background-color,color,scale] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.96] disabled:opacity-50"
          >
            <Folder size={13} className="shrink-0" />
            <span className="truncate">{label || 'Folder'}</span>
          </button>
        }
      >
        <div role="menu" aria-label="Folder">
          <MenuRow role="menuitem" onClick={() => {
            setOpen(false)
            setBrowsing(true)
          }}>
            <FolderOpen size={13} /> Choose folder…
          </MenuRow>
          {value ? (
            <MenuRow role="menuitem" onClick={() => {
              setOpen(false)
              save.mutate('')
            }}>
              <X size={13} /> Remove folder
            </MenuRow>
          ) : null}
        </div>
      </Popover>
      {browsing ? (
        <CreateProjectDialog
          initialPath={value}
          title="Choose folder"
          subtitle="This machine"
          submitLabel="Use folder"
          onSubmit={async (path) => {
            await save.mutateAsync(path)
            return { path, name: '', git: false }
          }}
          onClose={() => setBrowsing(false)}
          onCreated={() => setBrowsing(false)}
        />
      ) : null}
    </>
  )
}
