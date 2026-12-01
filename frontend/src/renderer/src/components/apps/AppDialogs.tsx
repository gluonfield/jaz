import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutDashboard, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { MenuRow } from '@/components/ui/Popover'
import { useToast } from '@/components/ui/toast'
import { appVersionsQuery, patchApp, rollbackApp, type JazApp } from '@/lib/api/apps'
import { addBoardTiles, boardsQuery } from '@/lib/api/boards'
import { shortDate } from '@/lib/format/time'
import { keys } from '@/lib/query/keys'

export function RenameAppModal({ app, onClose }: { app: JazApp; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [title, setTitle] = useState(app.title)
  const rename = useMutation({
    mutationFn: () => patchApp(app.id, { title: title.trim() }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.appsRoot })
      onClose()
    },
  })
  const ready = title.trim() !== '' && !rename.isPending
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Rename"
      footer={
        <>
          <p role="alert" className="min-w-0 truncate text-[12px] text-danger">{rename.isError ? rename.error.message : ''}</p>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!ready} onClick={() => rename.mutate()}>Save</Button>
          </div>
        </>
      }
    >
      <Input
        aria-label="Name"
        value={title}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && ready) rename.mutate()
        }}
      />
    </Modal>
  )
}

// Puts a published app on one of the boards as a tile.
export function AddToBoardModal({ app, onClose }: { app: JazApp; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const boards = useQuery(boardsQuery)
  const add = useMutation({
    mutationFn: (board: JazApp) => addBoardTiles(board.id, { app_ids: [app.id] }),
    onSuccess: (_, board) => {
      void queryClient.invalidateQueries({ queryKey: keys.appBoard(board.id) })
      toast(`Added to ${board.title}`)
      onClose()
    },
    onError: (error) => toast(error.message, 'danger'),
  })
  return (
    <Modal open onClose={onClose} size="sm" title="Add to board">
      {boards.data?.length === 0 ? (
        <p className="text-[13px] text-ink-3">No boards yet. Create one on the Boards tab of Apps.</p>
      ) : (
        <div className="-mx-2" role="menu" aria-label="Boards">
          {(boards.data ?? []).map((board) => (
            <MenuRow key={board.id} role="menuitem" disabled={add.isPending} onClick={() => add.mutate(board)}>
              <span className="flex items-center gap-2">
                <LayoutDashboard size={13} className="shrink-0" aria-hidden />
                <span className="truncate">{board.title}</span>
              </span>
            </MenuRow>
          ))}
        </div>
      )}
    </Modal>
  )
}

export function AppVersionsModal({ app, onClose }: { app: JazApp; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const versions = useQuery(appVersionsQuery(app.id))
  const [current, setCurrent] = useState(app.current_version)
  const rollback = useMutation({
    mutationFn: (version: number) => rollbackApp(app.id, version),
    onSuccess: ({ app: updated }) => {
      void queryClient.invalidateQueries({ queryKey: keys.appsRoot })
      setCurrent(updated.current_version)
      toast(`Restored version ${updated.current_version}`)
    },
    onError: (error) => toast(error.message, 'danger'),
  })
  return (
    <Modal open onClose={onClose} size="sm" title="Version history">
      <ul className="-mx-2">
        {(versions.data ?? []).map((v) => (
          <li key={v.version} className="flex h-9 items-center gap-2 rounded-[10px] px-2.5 text-[13px]">
            <span className="font-medium text-ink">Version {v.version}</span>
            <span className="min-w-0 flex-1 truncate text-ink-3">{shortDate(v.created_at)}</span>
            {v.version === current ? (
              <span className="px-2.5 text-[12px] text-ink-3">Current</span>
            ) : app.can_edit !== false ? (
              <Button variant="ghost" size="sm" disabled={rollback.isPending} onClick={() => rollback.mutate(v.version)}>
                <RotateCcw size={12} />
                Restore
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </Modal>
  )
}
