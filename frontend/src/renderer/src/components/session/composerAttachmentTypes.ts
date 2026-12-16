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
  return {
    id: item.id,
    name: item.name,
    ...(item.uri ? { uri: item.uri } : {}),
    ...(item.mime_type ? { mime_type: item.mime_type } : {}),
    ...(typeof item.size === 'number' && Number.isFinite(item.size) ? { size: item.size } : {}),
    ...(item.server_path ? { server_path: item.server_path } : {}),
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
  return {
    localId: item.localId,
    id: attachment.id,
    name: attachment.name,
    ...(attachment.uri ? { uri: attachment.uri } : {}),
    ...(attachment.mime_type ? { mime_type: attachment.mime_type } : {}),
    ...(typeof attachment.size === 'number' && Number.isFinite(attachment.size) ? { size: attachment.size } : {}),
    ...(attachment.server_path ? { server_path: attachment.server_path } : {}),
    ...(previewFile ? { previewFile } : {}),
  }
}
