import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Download, FileText, Folder, FolderPlus, LoaderCircle, Pencil, Trash2, Upload } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { documentFormat } from '@shared/fileReader'
import { Button } from '@/components/ui/Button'
import { FileDropScope, useFileDropTarget } from '@/components/ui/FileDrop'
import { Input } from '@/components/ui/Input'
import { SkeletonRows } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/toast'
import { apiWorkspaceSignal } from '@/lib/api/client'
import {
  deleteProjectFile,
  makeProjectDir,
  projectFilesQuery,
  projectFileUrl,
  renameProjectFile,
  uploadProjectFile,
} from '@/lib/api/projects'
import { uploadEntries, type UploadEntry } from '@/lib/droppedFiles'
import { formatBytes } from '@/lib/format/bytes'
import { relativeTime } from '@/lib/format/time'
import { keys } from '@/lib/query/keys'

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)
const parent = (path: string) => path.split('/').slice(0, -1).join('/')
const ICON_BUTTON =
  'grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-ink-3 opacity-0 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100'

type Props = { projectId: string; canEdit: boolean; onOpenVideo: (path: string) => void }

export function ProjectFilesPanel(props: Props) {
  return (
    <FileDropScope>
      <FilesBrowser {...props} />
    </FileDropScope>
  )
}

function NameInput({ initial, label, onSubmit, onCancel }: {
  initial: string
  label: string
  onSubmit: (name: string) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial)
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim()) onSubmit(name.trim())
      }}
    >
      <Input
        autoFocus
        aria-label={label}
        value={name}
        className="h-7 py-1"
        onChange={(event) => setName(event.target.value)}
        onBlur={onCancel}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }}
      />
    </form>
  )
}

function FilesBrowser({ projectId, canEdit, onOpenVideo }: Props) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dir, setDir] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [uploading, setUploading] = useState(0)
  const files = useQuery(projectFilesQuery(projectId, dir))
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: keys.projectFilesRoot(projectId) })
    void queryClient.invalidateQueries({ queryKey: keys.project(projectId) })
  }
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: refresh,
    onError: (error) => toast(error.message, 'danger'),
    onSettled: () => {
      setEditing(null)
      setConfirming(null)
    },
  })
  const upload = async (list: UploadEntry[]) => {
    const signal = apiWorkspaceSignal()
    setUploading((count) => count + 1)
    let failed = 0
    let firstError = ''
    for (const { path, file } of list) {
      if (signal.aborted) break
      const target = join(dir, path)
      try {
        if (file) await uploadProjectFile(projectId, target, file)
        else await makeProjectDir(projectId, target, true)
      } catch (error) {
        failed += 1
        firstError ||= `Couldn't upload ${path}: ${(error as Error).message}`
      }
    }
    setUploading((count) => count - 1)
    if (signal.aborted) return
    if (failed) toast(failed === 1 ? firstError : `${failed} uploads failed. ${firstError}`, 'danger')
    refresh()
  }
  const { overlay } = useFileDropTarget({
    disabled: !canEdit,
    identity: `${projectId}/${dir}`,
    onUpload: upload,
  })
  const crumbs = dir ? dir.split('/') : []
  const crumb = (label: ReactNode, path: string) => (
    <button
      type="button"
      onClick={() => setDir(path)}
      className="cursor-pointer truncate rounded px-1 text-ink-2 transition-colors hover:text-ink"
    >
      {label}
    </button>
  )

  return (
    <div className="flex min-h-48 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <nav aria-label="Folder" className="flex min-w-0 items-center gap-0.5 text-[13px]">
          {dir ? crumb('Files', '') : null}
          {crumbs.map((name, index) => (
            <span key={index} className="flex min-w-0 items-center gap-0.5">
              <ChevronRight size={12} className="shrink-0 text-ink-3" />
              {crumb(name, crumbs.slice(0, index + 1).join('/'))}
            </span>
          ))}
        </nav>
        {canEdit ? (
          <div className="flex shrink-0 items-center gap-1">
            {uploading > 0 ? <LoaderCircle size={13} className="animate-spin text-ink-3" aria-label="Uploading" /> : null}
            <Button variant="ghost" size="sm" onClick={() => setEditing('')}>
              <FolderPlus size={13} />
              New folder
            </Button>
            <Button variant="secondary" size="sm" onClick={() => inputRef.current?.click()}>
              <Upload size={13} />
              Upload
            </Button>
            <input
              ref={inputRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files?.length) void upload(uploadEntries(event.target.files))
                event.target.value = ''
              }}
            />
          </div>
        ) : null}
      </div>

      {files.isPending ? (
        <SkeletonRows count={3} />
      ) : files.isError ? (
        <p role="alert" className="text-[13px] text-danger">{files.error.message}</p>
      ) : (
        <ul className="divide-y divide-border/70 rounded-card border border-border bg-surface empty:hidden">
          {editing === '' ? (
            <li className="flex items-center gap-2.5 px-3 py-2">
              <Folder size={15} className="shrink-0 text-ink-3" />
              <NameInput
                initial=""
                label="Folder name"
                onSubmit={(name) => change.mutate(() => makeProjectDir(projectId, join(dir, name)))}
                onCancel={() => setEditing(null)}
              />
            </li>
          ) : null}
          {files.data.map((file) => (
            <li key={file.path} className="group flex min-h-11 items-center gap-2.5 px-3 py-1.5">
              {file.kind === 'dir' ? (
                <Folder size={15} className="shrink-0 text-ink-3" />
              ) : (
                <FileText size={15} className="shrink-0 text-ink-3" />
              )}
              {editing === file.path ? (
                <NameInput
                  initial={file.name}
                  label={`Rename ${file.name}`}
                  onSubmit={(name) => change.mutate(() => renameProjectFile(projectId, file.path, join(parent(file.path), name)))}
                  onCancel={() => setEditing(null)}
                />
              ) : file.kind === 'dir' || documentFormat(file.name) === 'video' ? (
                <button
                  type="button"
                  onClick={() => file.kind === 'dir' ? setDir(file.path) : onOpenVideo(file.path)}
                  className="link-line min-w-0 flex-1 cursor-pointer truncate text-left text-[13px] font-medium text-ink"
                >
                  {file.name}
                </button>
              ) : (
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{file.name}</span>
              )}
              <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">
                {file.kind === 'file' ? `${formatBytes(file.size_bytes)} · ` : ''}
                {relativeTime(file.updated_at)}
              </span>
              {file.kind === 'file' ? (
                <a href={projectFileUrl(projectId, file.path)} download={file.name} aria-label={`Download ${file.name}`} title="Download" className={ICON_BUTTON}>
                  <Download size={13} />
                </a>
              ) : (
                <span className="size-7 shrink-0" />
              )}
              {canEdit ? (
                <>
                  <button type="button" aria-label={`Rename ${file.name}`} title="Rename" onClick={() => setEditing(file.path)} className={ICON_BUTTON}>
                    <Pencil size={13} />
                  </button>
                  {confirming === file.path ? (
                    <Button variant="danger" size="sm" onClick={() => change.mutate(() => deleteProjectFile(projectId, file.path))}>
                      Delete
                    </Button>
                  ) : (
                    <button type="button" aria-label={`Delete ${file.name}`} title="Delete" onClick={() => setConfirming(file.path)} className={`${ICON_BUTTON} hover:text-danger`}>
                      <Trash2 size={13} />
                    </button>
                  )}
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {files.data?.length === 0 && editing !== '' ? (
        <p className="py-6 text-center text-[13px] text-ink-3">
          {canEdit ? 'No files yet. Drop files or folders here.' : 'No files yet.'}
        </p>
      ) : null}
      {overlay}
    </div>
  )
}
