import { memo } from 'react'
import type { ChatMessage, MessageBlock, MessageDelivery } from '@/lib/api/types'
import { browserAnnotationFromJSON } from '@/lib/messageContext'
import type { ComposerContext, ReplyTarget } from '@/lib/messageContext'
import { messageText } from '@/lib/messageText'
import type { Reaction } from '@/lib/reactions'
import { messageReply } from '@/lib/reply'
import { MessageActions } from '@/components/session/MessageActions'
import { AssistantMarkdown } from './AssistantMarkdown'
import { DeliveryStatus } from './DeliveryStatus'
import { UserMessageMarkdown } from './MessageMarkdown'
import { MessageAttachments, type MessageAttachment } from '@/components/session/MessageAttachments'
import { MessageContexts } from './MessageContexts'
import { useMessageMenu } from './MessageMenu'
import { ReplyQuote } from './Reply'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolCalls } from './ToolCalls'
import { isHiddenToolName } from './toolVisibility'

type ToolBlock = Extract<MessageBlock, { type: 'tool' }>

function messageContexts(message: ChatMessage): ComposerContext[] {
  return (
    message.blocks?.flatMap<ComposerContext>((block, index) => {
      if (block.type === 'quote') {
        const text = (block.text ?? '').trim()
        if (!text) return []
        const id = `${message.seq}-selection-${index}`
        return [{ id, type: 'selection' as const, text, comment: (block.comment ?? '').trim() || undefined }]
      }
      if (block.type === 'browser_annotation') {
        const annotation = browserAnnotationFromJSON(block.input_json)
        return annotation
          ? [{
              id: `${message.seq}-annotation-${index}`,
              type: 'browser_annotation' as const,
              browser_annotation: annotation,
            }]
          : []
      }
      return []
    }) ?? []
  )
}

function messageReasoning(message: ChatMessage): string {
  const text = message.blocks
    ?.filter((block) => block.type === 'reasoning')
    .map((block) => (block.text ?? '').trim())
    .filter(Boolean)
    .join('\n\n')
  return text || message.reasoning || ''
}

function isVisibleToolBlock(block: MessageBlock): block is Extract<MessageBlock, { type: 'tool' }> {
  return block.type === 'tool' && !isHiddenToolName(block.name)
}

export function UserBubble({
  text,
  createdAt,
  actorLabel,
  contexts = [],
  attachments = [],
  attachmentSessionId,
  delivery,
  anchor,
  reply,
  reactions,
}: {
  text: string
  createdAt?: string
  actorLabel?: string
  contexts?: ComposerContext[]
  attachments?: MessageAttachment[]
  attachmentSessionId?: string
  delivery?: MessageDelivery
  anchor?: string
  // The earlier message this one answers.
  reply?: ReplyTarget
  reactions?: Reaction[]
}) {
  const menu = useMessageMenu(anchor, 'user', text, reactions)
  return (
    <div {...menu.target} className="group/message flex flex-col items-end gap-1">
      {actorLabel ? (
        <span className="px-1 text-[11px] font-medium text-ink-3">{actorLabel}</span>
      ) : null}
      {reply ? <ReplyQuote reply={reply} /> : null}
      <MessageAttachments attachments={attachments} attachmentSessionId={attachmentSessionId} />
      {text || contexts.length ? (
        <div className="min-w-0 max-w-[84%] rounded-card bg-surface px-3.5 py-2.5 text-sm [overflow-wrap:break-word] select-text">
          <MessageContexts contexts={contexts} />
          <UserMessageMarkdown text={text} />
        </div>
      ) : null}
      {menu.pills}
      {delivery ? <DeliveryStatus delivery={delivery} /> : <MessageActions text={text} createdAt={createdAt} onReply={menu.reply} onReact={menu.react} />}
      {menu.menu}
    </div>
  )
}

export function AssistantBubble({
  text,
  createdAt,
  reasoning = '',
  tools = [],
  showCopy = true,
  onArtifactPrompt,
  anchor,
  reactions,
}: {
  text: string
  createdAt?: string
  reasoning?: string
  tools?: ToolBlock[]
  showCopy?: boolean
  onArtifactPrompt?: (text: string) => void
  anchor?: string
  reactions?: Reaction[]
}) {
  return (
    <div className="flex min-w-0 max-w-[var(--prose-max)] flex-col gap-2">
      <ThinkingBlock text={reasoning} />
      {text ? <AssistantMarkdown text={text} createdAt={createdAt} showCopy={showCopy} anchor={anchor} reactions={reactions} /> : null}
      <ToolCalls
        calls={tools.map((block) => ({
          key: block.id,
          name: block.name,
          args: block.input_json,
          result: block.result,
          pending: block.result === undefined || block.result === '',
        }))}
        onArtifactPrompt={onArtifactPrompt}
      />
    </div>
  )
}

export const Bubble = memo(function Bubble({
  message,
  showAssistantCopy = true,
  onArtifactPrompt,
  attachmentSessionId,
  anchor,
}: {
  message: ChatMessage
  showAssistantCopy?: boolean
  onArtifactPrompt?: (text: string) => void
  attachmentSessionId?: string
  // The key a reply names this message by.
  anchor?: string
}) {
  switch (message.role) {
    case 'user':
      return (
        <UserBubble
          text={messageText(message)}
          createdAt={message.created_at}
          actorLabel={message.actor_display_name || message.actor_email}
          contexts={messageContexts(message)}
          attachments={message.blocks?.filter((block) => block.type === 'attachment') ?? []}
          attachmentSessionId={attachmentSessionId}
          delivery={message.delivery}
          anchor={anchor}
          reply={messageReply(message)}
          reactions={message.reactions}
        />
      )
    case 'assistant': {
      return (
        <AssistantBubble
          text={messageText(message)}
          createdAt={message.created_at}
          reasoning={messageReasoning(message)}
          tools={message.blocks?.filter(isVisibleToolBlock) ?? []}
          showCopy={showAssistantCopy}
          onArtifactPrompt={onArtifactPrompt}
          anchor={anchor}
          reactions={message.reactions}
        />
      )
    }
    // system/developer prompts are plumbing, not conversation — never shown
    default:
      return null
  }
})
