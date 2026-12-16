import { Folder, Paperclip } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import {
  type ComponentProps,
  type RefCallback,
  createContext,
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { dataTransferHasFiles } from '@/components/ui/fileTransfer'
import { useToast } from '@/components/ui/toast'
import { apiWorkspaceSignal } from '@/lib/api/client'
import { prepareFileDrop, type FolderSummary, type UploadEntry } from '@/lib/droppedFiles'
import { useReducedEffectsMotion } from '@/lib/effectsMotion'
import { formatBytes } from '@/lib/format/bytes'

// File dropping, in one place: the app-shell guard that keeps a stray drop from
// navigating the window to its file:// URL, the scope a drop lands anywhere in,
// and the drop hook that lights that scope up. Guard and zones coordinate
// through event phases — the guard denies in capture (dropEffect 'none'), an
// active drop zone re-allows in bubble ('copy'). Text drags pass through
// untouched so dragging a selection into an input stays native.

const FileDropScopeContext = createContext<HTMLElement | null>(null)

/** The region a drop target inside it takes files from; a nested scope is a region of its own. */
export function FileDropScope({ ref, className = '', children, ...props }: Omit<ComponentProps<'div'>, 'ref'> & {
  ref?: RefCallback<HTMLDivElement>
}) {
  const [scope, setScope] = useState<HTMLDivElement | null>(null)
  const attach = useCallback((node: HTMLDivElement) => {
    setScope(node)
    const detach = ref?.(node)
    return () => {
      setScope(null)
      if (detach) detach()
      else ref?.(null)
    }
  }, [ref])
  return (
    <FileDropScopeContext value={scope}>
      <div {...props} ref={attach} className={`relative ${className}`} data-file-drop-scope="">
        {children}
      </div>
    </FileDropScopeContext>
  )
}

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

/** Takes files dropped anywhere in the enclosing FileDropScope; place `overlay` anywhere in the tree. */
export function useFileDropTarget(options: DropTarget) {
  const chat = 'onAttach' in options
  const scope = useContext(FileDropScopeContext)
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
  const { dragging, resolving } = useDropZone(scope, options, async (data, lifetime) => {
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
      {scope && createPortal(<FileDropOverlay visible={dragging || (resolving && !review)} preparing={resolving} chat={chat} />, scope)}
      {review && <FolderPreview {...review} chat={chat} />}
    </>
  )
  return { resolving, overlay }
}

function useDropZone(
  scope: HTMLElement | null,
  { disabled, identity }: DropZone,
  onDrop: (data: DataTransfer, signal: AbortSignal) => Promise<void>,
) {
  const handleDrop = useEffectEvent(onDrop)
  const [dragging, setDragging] = useState(false)
  const [pendingDrops, setPendingDrops] = useState(0)
  useLayoutEffect(() => {
    if (!scope || disabled) return
    const controller = new AbortController()
    const { signal } = controller
    // Every element a drag crosses, anywhere in the window, gets a dragenter
    // and then a dragleave, so the count reaches zero only when the drag
    // leaves the window. Where it is in between is the element under it.
    let depth = 0
    let watchdog: number | undefined
    const end = () => {
      window.clearTimeout(watchdog)
      depth = 0
      setDragging(false)
    }
    const ownsDrag = (event: DragEvent) =>
      document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-file-drop-scope]') === scope
    // A hovering drag re-fires dragover every ~350ms, but Chromium sometimes
    // loses the final dragleave; without a heartbeat the overlay would stick
    // after the drag is gone.
    const track = (event: DragEvent) => {
      window.clearTimeout(watchdog)
      watchdog = window.setTimeout(end, 1000)
      const owned = ownsDrag(event)
      setDragging(owned)
      return owned
    }
    const onDragEnter = (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      depth += 1
      if (track(event)) event.preventDefault()
    }
    const onDragOver = (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      if (!track(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) end()
    }
    const onTargetDrop = async (event: DragEvent) => {
      if (!dataTransferHasFiles(event.dataTransfer)) return
      end()
      if (!ownsDrag(event)) return
      event.preventDefault()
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
      end()
      setPendingDrops(0)
    }
  }, [disabled, identity, scope])
  return { dragging, resolving: pendingDrops > 0 }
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

// The whole scope lights up in the theme's hue, edged like the card it fills,
// so a drop anywhere in it reads as accepted.
function FileDropOverlay({ visible, preparing, chat }: { visible: boolean; preparing: boolean; chat: boolean }) {
  const reducedMotion = useReducedEffectsMotion()
  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.div
          key="drop-overlay"
          className="pointer-events-none absolute inset-0 z-file-drop grid place-items-center rounded-[13px] bg-bg/70 p-3 backdrop-blur-[1.5px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
        >
          <div aria-hidden className="absolute inset-0 rounded-[inherit] bg-primary/5 shadow-[inset_0_0_0_2px_var(--color-primary)]" />
          <motion.div
            className="relative flex items-center gap-2 rounded-full bg-surface px-4 py-2.5 shadow-[0_2px_8px_rgba(0,0,0,0.08),0_12px_30px_rgba(0,0,0,0.16)]"
            initial={reducedMotion ? false : { y: 8, scale: 0.98 }}
            animate={{ y: 0, scale: 1 }}
            exit={reducedMotion ? undefined : { y: 5, scale: 0.985 }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
          >
            <Paperclip size={15} className="shrink-0 text-primary" />
            <span className="text-sm font-medium text-ink">
              {preparing ? 'Preparing files…' : `Drop files or folders to ${chat ? 'attach' : 'upload'}`}
            </span>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
