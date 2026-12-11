import type { Attachment } from './api/types'
import { contextAttachments, contextInputs } from './messageContext'
import type { ComposerContext, MessageContextInput } from './messageContext'
export type { BrowserAnnotation, ComposerContext, MessageContextInput, ReplyTarget } from './messageContext'
export { contextInputs, contextLabel, contextPreviewText } from './messageContext'

export interface SendMessageOptions {
  planRequested?: boolean
  goalRequested?: boolean
  files?: File[]
  attachments?: Attachment[]
  contexts?: ComposerContext[]
}

export type SendMessageHandler = (
  text: string,
  options?: SendMessageOptions,
  restoreDraft?: () => boolean,
) => void | Promise<void>

export interface PreparedSendMessage {
  contexts: MessageContextInput[]
  attachments: Attachment[]
}

export function preparedSendMessage(options: SendMessageOptions = {}, uploaded: Attachment[] = []): PreparedSendMessage {
  const contexts = options.contexts ?? []
  return {
    contexts: contextInputs(contexts),
    attachments: [...(options.attachments ?? []), ...contextAttachments(contexts), ...uploaded],
  }
}
