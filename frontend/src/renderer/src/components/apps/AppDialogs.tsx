import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutDashboard } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { MenuRow } from '@/components/ui/Popover'
import { useToast } from '@/components/ui/toast'
import { patchApp, type JazApp } from '@/lib/api/apps'
import { addBoardTiles, boardsQuery } from '@/lib/api/boards'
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
        <p className="text-[13px] text-ink-3">No boards yet. Create one on the Boards tab of Artifacts.</p>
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
