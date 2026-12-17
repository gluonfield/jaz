import { useState } from 'react'
import { File as FileIcon, Image as ImageIcon, LoaderCircle, X } from 'lucide-react'
import { documentKind, FileTypeIcon, type DocumentKind } from '@/components/ui/FileTypeIcon'
import { Modal } from '@/components/ui/Modal'
import { cloudAttachmentReference } from '@/lib/api/cloudUploads'
import { effectiveCloudRunId, sessionAttachmentUrl } from '@/lib/api/sessions'
import type { Attachment } from '@/lib/api/types'
import { useFileLinks } from '@/lib/fileLinks'
import { useObjectUrl } from '@/lib/hooks/useObjectUrl'

const IMAGE_MIME_TYPES = new Set([
  'image/avif',
  'image/bmp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/jpeg',
  'image/png',
  'image/tiff',
  'image/webp',
])

export type MessageAttachment = Partial<Attachment> & {
  name: string
  file?: File
  uploading?: boolean
  error?: string
}

export function MessageAttachments({
  attachments,
  attachmentSessionId,
}: {
  attachments: MessageAttachment[]
  attachmentSessionId?: string
}) {
  if (!attachments.length) {
    return null
  }
  const images = attachments.filter(isImageAttachment)
  const files = attachments.filter((attachment) => !isImageAttachment(attachment))
  return (
    <div className="mb-1 flex max-w-[84%] flex-col items-end gap-2">
      {[images, files].map((row, rowIndex) => (
        <div key={rowIndex} className="flex flex-wrap items-end justify-end gap-2 empty:hidden">
          {row.map((attachment, index) => (
            <AttachmentTile
              key={attachmentKey(attachment, index)}
              attachment={attachment}
              attachmentSessionId={attachmentSessionId}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

type Variant = 'composer' | 'message'

export function AttachmentTile({
  attachment,
  attachmentSessionId,
  variant = 'message',
}: {
  attachment: MessageAttachment
  attachmentSessionId?: string
  variant?: Variant
}) {
  const kind = documentKind(attachment.name)
  return kind
    ? <DocumentCard attachment={attachment} kind={kind} variant={variant} />
    : <MediaTile attachment={attachment} attachmentSessionId={attachmentSessionId} variant={variant} />
}

function MediaTile({ attachment, attachmentSessionId, variant }: { attachment: MessageAttachment; attachmentSessionId?: string; variant: Variant }) {
  const [open, setOpen] = useState(false)
  const [failedSrc, setFailedSrc] = useState('')
  const isImage = isImageAttachment(attachment)
  const objectUrl = useObjectUrl(isImage ? attachment.file : undefined)
  const src = objectUrl || attachmentContentUrl(attachment, attachmentSessionId)
  const available = isImage && Boolean(src) && src !== failedSrc
  if (!available && variant === 'message') {
    return <FileAttachmentPill attachment={attachment} />
  }
  return (
    <>
      <button
        type="button"
        aria-label={`${available ? 'Open ' : ''}${attachment.name}`}
        title={attachmentTitle(attachment)}
        disabled={!available}
        className={`relative block max-w-full shrink-0 overflow-hidden rounded-[10px] bg-bg text-left enabled:cursor-zoom-in focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${variant === 'message' ? 'size-20' : available ? 'size-30' : 'h-30 w-40'}`}
        onClick={() => setOpen(true)}
      >
        {available ? (
          <img
            src={src}
            alt={attachment.name}
            loading="lazy"
            onError={() => setFailedSrc(src)}
            className="block size-full rounded-[10px] object-cover outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
          />
        ) : (
          <div className="flex h-full flex-col">
            <div className="grid min-h-0 flex-1 place-items-center text-ink-3">
              <FileIcon size={20} aria-hidden />
            </div>
            <div className="flex min-w-0 items-center gap-1.5 px-2.5 py-2 text-xs text-ink">
              <FileIcon size={13} className="shrink-0" aria-hidden />
              <span className="truncate">{attachment.name}</span>
            </div>
          </div>
        )}
        <AttachmentStatusBadge attachment={attachment} />
      </button>
      {available ? (
        <ImageAttachmentModal
          attachment={attachment}
          src={src}
          open={open}
          onClose={() => setOpen(false)}
          onError={() => setFailedSrc(src)}
        />
      ) : null}
    </>
  )
}

// A document opens in the thread's reader: by its server path on a local
// backend, or as a file of the thread's run in Cloud.
function DocumentCard({ attachment, kind, variant }: { attachment: MessageAttachment; kind: DocumentKind; variant: Variant }) {
  const links = useFileLinks()
  const runId = links ? effectiveCloudRunId(links.sessionId, links.cloudRunId) : undefined
  const file = runId ? cloudAttachmentReference(runId, attachment)
    : attachment.server_path ? { path: attachment.server_path } : undefined
  const open = links && file ? () => links.onOpen(file) : undefined
  const status = attachmentStatus(attachment)
  return (
    <button
      type="button"
      disabled={!open}
      aria-label={open ? `Open ${attachment.name}` : undefined}
      title={attachment.error ?? attachment.name}
      // In the composer the card keeps clear of its remove button.
      className={`flex w-80 max-w-full items-center gap-3 rounded-[14px] border border-border py-2.5 pl-3 text-left transition-colors duration-150 enabled:cursor-pointer enabled:hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${variant === 'composer' ? 'bg-bg pr-11' : 'bg-surface pr-4'}`}
      onClick={open}
    >
      <FileTypeIcon kind={kind} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm/5 font-medium text-ink">{attachment.name}</span>
        <span role={status ? 'status' : undefined} className={`flex items-center gap-1 text-[13px]/[18px] ${attachment.error ? 'text-danger' : 'text-ink-3'}`}>
          {attachment.uploading ? <LoaderCircle size={11} className="animate-spin" aria-hidden /> : null}
          {status || kind.type}
        </span>
      </span>
    </button>
  )
}

export function AttachmentStatusBadge({ attachment }: { attachment: MessageAttachment }) {
  const status = attachmentStatus(attachment)
  if (!status) {
    return null
  }
  return (
    <span role="status" className={`absolute top-2 left-2 flex items-center gap-1 rounded-md bg-bg/95 px-1.5 py-1 text-[10px] ${attachment.error ? 'text-danger' : 'text-ink-2'}`}>
      {attachment.uploading ? <LoaderCircle size={11} className="animate-spin" aria-hidden /> : null}
      {status}
    </span>
  )
}

function ImageAttachmentModal({
  attachment,
  src,
  open,
  onClose,
  onError,
}: {
  attachment: MessageAttachment
  src: string
  open: boolean
  onClose: () => void
  onError: () => void
}) {
  return (
    <Modal open={open} onClose={onClose} title={attachment.name} size="fit" chromeless>
      <figure className="flex max-h-[calc(100dvh-3rem)] min-h-0 flex-col bg-black/90">
        <div className="grid min-h-0 flex-1 place-items-center p-3 sm:p-4">
          <img
            src={src}
            alt={attachment.name}
            onError={onError}
            className="max-h-[calc(100dvh-7rem)] max-w-full rounded-[8px] object-contain outline outline-1 -outline-offset-1 outline-white/10"
          />
        </div>
        <figcaption className="flex min-h-9 items-center gap-2 px-3 py-2 text-[12px] text-white/70 contain-inline-size sm:px-4">
          <span className="min-w-0 flex-1 truncate text-white/85">{attachment.name}</span>
          <span className="shrink-0 tabular-nums">{attachmentStatus(attachment) || formatAttachmentSize(attachment.size)}</span>
        </figcaption>
      </figure>
    </Modal>
  )
}

export function FileAttachmentPill({
  attachment,
  autoFocus,
  onRemove,
}: {
  attachment: MessageAttachment
  autoFocus?: boolean
  onRemove?: () => void
}) {
  const Icon = isImageAttachment(attachment) ? ImageIcon : FileIcon
  const status = attachmentStatus(attachment)
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full bg-surface py-1.5 pl-2.5 text-sm text-ink-2 ring-1 ring-inset ring-border/70 ${onRemove ? 'pr-1.5' : 'pr-2.5'}`}
      title={attachmentTitle(attachment)}
    >
      <Icon size={13} className="shrink-0 text-ink-3" aria-hidden />
      <span className="min-w-0 truncate text-ink">{attachment.name}</span>
      {status ? (
        <span role="status" className={`shrink-0 ${attachment.error ? 'text-danger' : 'text-ink-3'}`}>{status}</span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          autoFocus={autoFocus}
          className="grid size-5 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-ink/10 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary"
          aria-label={`Remove ${attachment.name}`}
          title={`Remove ${attachment.name}`}
          onClick={onRemove}
        >
          <X size={12} />
        </button>
      ) : null}
    </span>
  )
}

function attachmentStatus(attachment: MessageAttachment): string {
  if (attachment.error) {
    return 'Failed'
  }
  return attachment.uploading ? 'Uploading' : ''
}

function attachmentContentUrl(attachment: MessageAttachment, attachmentSessionId?: string): string {
  if (attachment.uri && !attachment.uri.startsWith('file:')) return attachment.uri
  if (attachmentSessionId && attachment.id) return sessionAttachmentUrl(attachmentSessionId, attachment.id)
  return ''
}

function isImageAttachment(attachment: MessageAttachment): boolean {
  const mime = attachment.mime_type?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return IMAGE_MIME_TYPES.has(mime) || /\.(avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(attachment.name)
}

function formatAttachmentSize(size?: number): string {
  if (!size) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function attachmentTitle(attachment: MessageAttachment): string {
  return attachment.error ?? attachment.uri ?? attachment.name
}

function attachmentKey(attachment: MessageAttachment, index: number): string {
  return attachment.id ?? `${attachment.name}-${index}`
}
