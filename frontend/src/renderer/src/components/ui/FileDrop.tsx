import { Folder, Paperclip } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  type HTMLAttributes,
  createContext,
  forwardRef,
  useContext,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { dataTransferHasFiles } from '@/components/ui/fileTransfer'
import { useToast } from '@/components/ui/toast'
import { apiWorkspaceSignal } from '@/lib/api/client'
import { prepareFileDrop, type FolderSummary, type UploadEntry } from '@/lib/droppedFiles'
import { formatBytes } from '@/lib/format/bytes'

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

type DropZone = { disabled?: boolean; identity?: string }
type DropTarget = DropZone & (
  | { onAttach: (files: File[], paths: string[]) => void }
  | { onUpload: (entries: UploadEntry[]) => void }
)

type Review = { summary: FolderSummary; onClose: (accepted: boolean) => void }

export function useFileDropTarget<T extends HTMLElement>(options: DropTarget) {
  const chat = 'onAttach' in options
  const toast = useToast()
  const [reviews, setReviews] = useState<Review[]>([])
  const confirm = (summary: FolderSummary, signal: AbortSignal) => new Promise<boolean>((resolve) => {
    const review = { summary, onClose }
    function onClose(accepted: boolean) {
      signal.removeEventListener('abort', cancel)
      setReviews((pending) => pending.filter((item) => item !== review))
      resolve(accepted)
    }
    const cancel = () => onClose(false)
    signal.addEventListener('abort', cancel)
    setReviews((pending) => [...pending, review])
  })
  const zone = useDropZone<T>(options, async (data, lifetime) => {
    const signal = apiWorkspaceSignal(lifetime)
    try {
      const drop = await prepareFileDrop(data, chat, signal, confirm)
      if (!drop || signal.aborted) return
      if (drop.unavailable) toast('Couldn’t access a dropped item', 'danger')
      if ('onAttach' in options) options.onAttach(drop.files, drop.paths)
      else if (drop.entries.length) options.onUpload(drop.entries)
    } catch (error) {
      if (!signal.aborted) toast(`Couldn’t prepare the drop. ${error instanceof Error ? error.message : String(error)}`, 'danger')
    }
  })
  const review = reviews[0]
  const overlay = (
    <>
      <FileDropOverlay visible={zone.dragging || (zone.resolving && !review)} preparing={zone.resolving} chat={chat} />
      {review && <FolderPreview {...review} chat={chat} />}
    </>
  )
  return { ...zone, overlay }
}

function useDropZone<T extends HTMLElement>(
  { disabled, identity }: DropZone,
  onDrop: (data: DataTransfer, signal: AbortSignal) => Promise<void>,
) {
  const scope = useContext(FileDropScopeContext)
  const dropTargetRef = useRef<T>(null)
  const handleDrop = useEffectEvent(onDrop)
  const [dragging, setDragging] = useState(false)
  const [pendingDrops, setPendingDrops] = useState(0)
  useLayoutEffect(() => {
    const target = dropTargetRef.current
    if (!target || disabled) return
    const controller = new AbortController()
    const { signal } = controller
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
      setPendingDrops((count) => count + 1)
      try {
        await handleDrop(event.dataTransfer, signal)
      } finally {
        if (!signal.aborted) setPendingDrops((count) => count - 1)
      }
    }
    window.addEventListener('dragenter', onDragEnter, { signal })
    window.addEventListener('dragover', onDragOver, { signal })
    window.addEventListener('dragleave', onDragLeave, { signal })
    window.addEventListener('drop', onTargetDrop, { signal })
    return () => {
      controller.abort()
      clear()
      setPendingDrops(0)
    }
  }, [disabled, identity, scope])
  return { dropTargetRef, dragging, resolving: pendingDrops > 0 }
}

function FolderPreview({ summary, chat, onClose }: Review & { chat: boolean }) {
  const { names, count, bytes } = summary
  return (
    <Modal
      open
      size="sm"
      title={chat ? 'Attach files' : 'Upload to project files'}
      icon={<Folder size={18} />}
      onClose={() => onClose(false)}
      description={chat ? 'Each folder will be attached as a ZIP snapshot.' : 'Matching files in the project will be replaced.'}
      footer={<>
        <Button onClick={() => onClose(false)}>Cancel</Button>
        <Button variant="primary" onClick={() => onClose(true)}>{chat ? 'Attach' : 'Upload'}</Button>
      </>}
    >
      <p className="break-words text-sm font-medium">{names.join(', ')}</p>
      <p className="mt-1 text-sm tabular-nums">{count} {count === 1 ? 'file' : 'files'} · {formatBytes(bytes)}</p>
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
