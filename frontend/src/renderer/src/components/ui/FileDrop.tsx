import { Folder, Paperclip } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  type HTMLAttributes,
  type ReactNode,
  createContext,
  forwardRef,
  useContext,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { apiBaseUrl, apiWorkspaceSignal, isCloudApiWorkspace, isLocalBackendUrl } from '@/lib/api/client'
import { formatBytes } from '@/lib/format/bytes'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/toast'
import { folderSnapshot, readFileDrop, uploadEntries, type DroppedFiles, type UploadEntry } from '@/components/ui/droppedFiles'
import { dataTransferHasFiles } from '@/components/ui/fileTransfer'

// File dropping, in one place: the app-shell guard that keeps a stray drop from
// navigating the window to its file:// URL, the scoped drop hook, and the
// local overlay. Guard and zones coordinate through
// event phases — the guard denies in capture (dropEffect 'none'), an active
// drop zone re-allows in bubble ('copy'). Text drags pass through untouched
// so dragging a selection into an input stays native.

const FileDropScopeContext = createContext<string | undefined>(undefined)

export const FileDropScope = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function FileDropScope(
  { children, ...props },
  ref,
) {
  const id = useId()
  return (
    <FileDropScopeContext.Provider value={id}>
      <div {...props} ref={ref} data-file-drop-scope={id}>
        {children}
      </div>
    </FileDropScopeContext.Provider>
  )
})

/** Install once at startup, before any drop zone mounts. */
export function installFileDropGuard() {
  window.addEventListener(
    'dragover',
    (event) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
    },
    true,
  )
  window.addEventListener(
    'drop',
    (event) => {
      if (dataTransferHasFiles(event.dataTransfer)) event.preventDefault()
    },
    true,
  )
}

type DropTarget = { disabled?: boolean; identity?: string } & (
  | { onAttach: (files: File[], paths: string[]) => void }
  | { onUpload: (entries: UploadEntry[]) => void }
)

export function useFileDropTarget<T extends HTMLElement>(options: DropTarget) {
  const { disabled, identity } = options
  const chat = 'onAttach' in options
  const scope = useContext(FileDropScopeContext)
  const toast = useToast()
  const dropTargetRef = useRef<T>(null)
  const deliverDrop = useEffectEvent(({ files, paths, folders }: DroppedFiles) => {
    if ('onAttach' in options) options.onAttach(files, paths)
    else options.onUpload(uploadEntries(files, folders))
  })
  const [preview, setPreview] = useState<ReactNode>()
  const [dragging, setDragging] = useState(false)
  const [pendingDrops, setPendingDrops] = useState(0)
  useLayoutEffect(() => {
    const target = dropTargetRef.current
    if (!target) return
    if (disabled) return
    const controller = new AbortController()
    let reviewing = false
    const confirmFolders = (drop: DroppedFiles, signal: AbortSignal) => new Promise<boolean>((resolve) => {
      if (reviewing) throw new Error('Finish reviewing the previous folder first.')
      reviewing = true
      const close = (ok: boolean) => {
        signal.removeEventListener('abort', cancel)
        setPreview(null)
        reviewing = false
        resolve(ok)
      }
      const cancel = () => close(false)
      signal.addEventListener('abort', cancel)
      setPreview(<FolderPreview drop={drop} chat={chat} onClose={close} />)
    })
    // dragenter/dragleave fire per child; the counter nets out nested targets
    // so only leaving this scope (or dropping) clears its overlay.
    let depth = 0
    let watchdog: number | undefined
    const clear = () => {
      window.clearTimeout(watchdog)
      depth = 0
      setDragging(false)
    }
    const ownsDrag = (event: DragEvent) => {
      const hover = document.elementFromPoint(event.clientX, event.clientY)
      if (!hover) return false
      if (scope) return hover.closest<HTMLElement>('[data-file-drop-scope]')?.dataset.fileDropScope === scope
      return target.contains(hover)
    }
    const syncDrag = (event: DragEvent) => {
      if (!ownsDrag(event)) {
        clear()
        return false
      }
      setDragging(true)
      armWatchdog()
      return true
    }
    // A hovering drag re-fires dragover every ~350ms, but Chromium sometimes
    // loses the final dragleave; without a heartbeat the overlay would stick
    // after the drag is gone.
    const armWatchdog = () => {
      window.clearTimeout(watchdog)
      watchdog = window.setTimeout(clear, 1000)
    }
    const onDragEnter = (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      depth += 1
      if (syncDrag(event)) event.preventDefault()
    }
    const onDragOver = (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      if (!syncDrag(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) clear()
    }
    const onTargetDrop = async (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      if (!ownsDrag(event)) {
        clear()
        return
      }
      event.preventDefault()
      clear()
      if (!event.dataTransfer) return
      const signal = apiWorkspaceSignal(controller.signal)
      const live = chat && !!window.jaz && isLocalBackendUrl(apiBaseUrl()) && !isCloudApiWorkspace()
      setPendingDrops((count) => count + 1)
      try {
        const drop = await readFileDrop(event.dataTransfer, live, signal)
        if (signal.aborted) return
        if (drop.unavailable) toast('Couldn’t access a dropped item', 'danger')
        if (drop.folders.length && !await confirmFolders(drop, signal)) return
        if (chat) {
          for (const folder of drop.folders) drop.files.push(await folderSnapshot(folder, signal))
        }
        if (!signal.aborted && (drop.files.length || drop.paths.length || drop.folders.length)) deliverDrop(drop)
      } catch (error) {
        if (!signal.aborted) toast(`Couldn’t prepare the drop: ${(error as Error).message}`, 'danger')
      } finally {
        if (!controller.signal.aborted) setPendingDrops((count) => count - 1)
      }
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onTargetDrop)
    return () => {
      controller.abort()
      clear()
      setPendingDrops(0)
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onTargetDrop)
    }
  }, [chat, disabled, identity, scope, toast])
  const resolving = pendingDrops > 0
  const overlay = (
    <>
      <FileDropOverlay visible={dragging || (resolving && !preview)} preparing={resolving} chat={chat} />
      {preview}
    </>
  )
  return { dropTargetRef, dragging, resolving, overlay }
}

function FolderPreview({ drop, chat, onClose }: { drop: DroppedFiles; chat: boolean; onClose: (ok: boolean) => void }) {
  const names = [...drop.folders, ...drop.files].map(({ name }) => name)
  const files = uploadEntries(drop.files, drop.folders).flatMap(({ file }) => file ? [file] : [])
  const size = files.reduce((sum, file) => sum + file.size, 0)
  return (
    <Modal
      open
      size="sm"
      title={chat ? 'Attach folder snapshot' : 'Upload to project files'}
      icon={<Folder size={18} />}
      onClose={() => onClose(false)}
      description={chat ? 'Each folder will be attached as a ZIP file.' : 'Matching files in the project will be replaced.'}
      footer={<>
        <Button onClick={() => onClose(false)}>Cancel</Button>
        <Button variant="primary" onClick={() => onClose(true)}>{chat ? 'Attach' : 'Upload'}</Button>
      </>}
    >
      <p className="break-words text-sm font-medium">{names.join(', ')}</p>
      <p className="mt-1 text-sm tabular-nums">{files.length} {files.length === 1 ? 'file' : 'files'} · {formatBytes(size)}</p>
      <p className="mt-2 text-[13px] text-ink-2">Files and folders starting with a dot are skipped, along with Thumbs.db and desktop.ini.</p>
    </Modal>
  )
}

function FileDropOverlay({ visible, preparing, chat }: { visible: boolean; preparing: boolean; chat: boolean }) {
  const reducedMotion = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.div
          key="drop-overlay"
          className="pointer-events-none absolute inset-0 z-file-drop rounded-[14px] bg-bg/68 backdrop-blur-[1.5px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
        >
          <div
            aria-hidden
            className="absolute inset-0 rounded-[14px] shadow-[inset_0_0_0_1.5px_var(--color-primary),0_10px_35px_rgba(0,0,0,0.16)]"
          />
          <motion.div
            className="grid h-full min-h-24 place-items-center p-3"
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 5, scale: 0.985 }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
          >
            <div className="flex items-center gap-2 rounded-full bg-surface px-4 py-2.5 shadow-[0_2px_8px_rgba(0,0,0,0.08),0_12px_30px_rgba(0,0,0,0.16)]">
              <Paperclip size={15} className="shrink-0 text-primary" />
              <span className="text-sm font-medium text-ink">
                {preparing ? 'Preparing files…' : `Drop files or folders to ${chat ? 'attach' : 'upload'}`}
              </span>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
