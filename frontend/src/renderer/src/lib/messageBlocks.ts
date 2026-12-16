import type { Attachment, ChatMessage, MessageBlock } from './api/types'
import { browserAnnotationFromJSON, normalizeBrowserAnnotation, type ComposerContext } from './messageContext'
import type { MessageContext } from './api/canonicalThreadTypes'

type MessageAttachmentInput = Pick<Attachment, 'name'> & Partial<Attachment>

export function userInputMessageBlocks(
  content: string,
  contexts: MessageContext[] = [],
  attachments: MessageAttachmentInput[] = [],
): MessageBlock[] {
  return [
    ...contexts.flatMap<MessageBlock>((context) => {
      switch (context.type) {
        case 'reply':
          return context.id && context.text && (context.role === 'user' || context.role === 'assistant')
            ? [{ type: 'reply', id: context.id, role: context.role, text: context.text }]
            : []
        case 'selection':
          return context.text ? [{ type: 'quote', text: context.text, comment: context.comment }] : []
        case 'voice':
          return context.id && context.text ? [{ type: 'voice_context', id: context.id, request_id: context.request_id, text: context.text }] : []
        case 'browser_annotation':
          return [{ type: 'browser_annotation', input_json: JSON.stringify(context.browser_annotation) }]
        default:
          return []
      }
    }),
    { type: 'text', text: content },
    ...attachments.flatMap<MessageBlock>((attachment) =>
      attachment.id
        ? [{
            type: 'attachment',
            id: attachment.id,
            name: attachment.name,
            uri: attachment.uri,
            mime_type: attachment.mime_type,
            size: attachment.size,
            server_path: attachment.server_path,
          }]
        : [],
    ),
  ]
}

export function contextChips(contexts: MessageContext[] = [], key: string): ComposerContext[] {
  return contexts.flatMap<ComposerContext>((context, index) => {
    const id = `${key}-${index}`
    if (context.type === 'selection') {
      const text = context.text?.trim()
      return text ? [{ id, type: 'selection', text, comment: context.comment?.trim() || undefined }] : []
    }
    if (context.type === 'browser_annotation') {
      const annotation = normalizeBrowserAnnotation(context.browser_annotation)
      return annotation ? [{ id, type: 'browser_annotation', browser_annotation: annotation }] : []
    }
    return []
  })
}

export function messageContexts(message: ChatMessage): ComposerContext[] {
  const contexts = message.blocks?.flatMap<MessageContext>((block) => {
    if (block.type === 'quote') {
      return [{ type: 'selection', text: block.text, comment: block.comment }]
    }
    if (block.type === 'browser_annotation') {
      const annotation = browserAnnotationFromJSON(block.input_json)
      return annotation ? [{ type: 'browser_annotation', browser_annotation: annotation }] : []
    }
    return []
  })
  return contextChips(contexts, String(message.seq))
}
