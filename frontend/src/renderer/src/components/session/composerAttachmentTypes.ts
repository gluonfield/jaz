import type { MessageAttachment } from '@/components/session/MessageAttachments'
import type { Attachment } from '@/lib/api/types'

export type ComposerAttachment = MessageAttachment & {
  localId: string
  previewFile?: File
}

export function fileAttachment(file: File): ComposerAttachment {
  return { localId: crypto.randomUUID(), name: file.name, size: file.size, ...(file.type ? { mime_type: file.type } : {}), file }
}

export function uploadedAttachment(item: ComposerAttachment): Attachment | null {
  if (item.uploading || item.error || !item.id) return null
  return savedAttachment({ ...item, id: item.id })
}

// An uploaded attachment's own fields, leaving out empty ones.
function savedAttachment({ id, name, uri, mime_type, size, server_path }: Attachment): Attachment {
  return {
    id,
    name,
    ...(uri ? { uri } : {}),
    ...(mime_type ? { mime_type } : {}),
    ...(typeof size === 'number' && Number.isFinite(size) ? { size } : {}),
    ...(server_path ? { server_path } : {}),
  }
}

export function composerAttachmentPreviewFile(item: ComposerAttachment): File | undefined {
  return item.previewFile ?? item.file
}

export function pendingUploadFile(item: ComposerAttachment): File | null {
  return item.file ?? null
}

export function withUploadedAttachment(item: ComposerAttachment, attachment: Attachment): ComposerAttachment {
  const previewFile = item.previewFile ?? item.file
  return { localId: item.localId, ...savedAttachment(attachment), ...(previewFile ? { previewFile } : {}) }
}
