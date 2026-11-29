import type { Attachment, MessageBlock } from './api/types'
import type { MessageContextInput } from './messageContext'

type MessageAttachmentInput = Pick<Attachment, 'name'> & Partial<Attachment>

export function userInputMessageBlocks(
  content: string,
  contexts: MessageContextInput[] = [],
  attachments: MessageAttachmentInput[] = [],
): MessageBlock[] {
  return [
    ...contexts.flatMap<MessageBlock>((context) => {
      switch (context.type) {
        case 'reply':
          return [context]
        case 'selection':
          return context.text ? [{ type: 'quote', text: context.text, comment: context.comment }] : []
        case 'voice':
          return [{ type: 'voice_context', id: context.id, request_id: context.request_id, text: context.text }]
        case 'browser_annotation':
          return [{ type: 'browser_annotation', input_json: JSON.stringify(context.browser_annotation) }]
        case 'canvas':
        case 'app':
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
          }]
        : [],
    ),
  ]
}
