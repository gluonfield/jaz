import { memo } from 'react'
import type { ChatMessage, MessageBlock, MessageDelivery } from '@/lib/api/types'
import { messageContexts } from '@/lib/messageBlocks'
import type { ComposerContext } from '@/lib/messageContext'
import { messageText } from '@/lib/messageText'
import { CopyMessageButton, MessageActions } from '@/components/session/MessageActions'
import { AssistantMarkdown, type AssistantActions } from './AssistantMarkdown'
import { DeliveryStatus } from './DeliveryStatus'
import { UserMessageMarkdown } from './MessageMarkdown'
import { MessageAttachments, type MessageAttachment } from '@/components/session/MessageAttachments'
import { MessageContexts } from './MessageContexts'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolCalls } from './ToolCalls'
import { isHiddenToolName } from '@/lib/toolVisibility'

type ToolBlock = Extract<MessageBlock, { type: 'tool' }>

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
  stacked = false,
}: {
  text: string
  createdAt?: string
  actorLabel?: string
  contexts?: ComposerContext[]
  attachments?: MessageAttachment[]
  attachmentSessionId?: string
  delivery?: MessageDelivery
  // One of several sent in a row: its copy and time sit beside it, not under.
  stacked?: boolean
}) {
  const bubble = text || contexts.length ? (
    <div className="min-w-0 max-w-[84%] rounded-bubble bg-surface px-3.5 py-2.5 text-sm [overflow-wrap:break-word] select-text">
      <MessageContexts contexts={contexts} />
      <UserMessageMarkdown text={text} />
    </div>
  ) : null
  const status = delivery ? <DeliveryStatus delivery={delivery} /> : <MessageActions button={text ? <CopyMessageButton text={text} /> : null} createdAt={createdAt} mine beside={stacked} />
  return (
    <div className="group/message flex flex-col items-end gap-1">
      {actorLabel ? (
        <span className="px-1 text-[11px] font-medium text-ink-3">{actorLabel}</span>
      ) : null}
      <MessageAttachments attachments={attachments} attachmentSessionId={attachmentSessionId} />
      {stacked ? <div className="flex w-full flex-row-reverse items-center gap-3">{bubble}{status}</div> : <>{bubble}{status}</>}
    </div>
  )
}

export function AssistantBubble({
  text,
  createdAt,
  reasoning = '',
  tools = [],
  assistantActions,
  onArtifactPrompt,
}: {
  text: string
  createdAt?: string
  reasoning?: string
  tools?: ToolBlock[]
  assistantActions?: AssistantActions
  onArtifactPrompt?: (text: string) => void
}) {
  return (
    <div className="flex min-w-0 max-w-[var(--prose-max)] flex-col gap-2">
      <ThinkingBlock text={reasoning} />
      {text ? <AssistantMarkdown text={text} createdAt={createdAt} assistantActions={assistantActions} /> : null}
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
  stacked,
  assistantActions,
  onArtifactPrompt,
  attachmentSessionId,
}: {
  message: ChatMessage
  stacked?: boolean
  assistantActions?: AssistantActions
  onArtifactPrompt?: (text: string) => void
  attachmentSessionId?: string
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
          stacked={stacked}
        />
      )
    case 'assistant': {
      return (
        <AssistantBubble
          text={messageText(message)}
          createdAt={message.created_at}
          reasoning={messageReasoning(message)}
          tools={message.blocks?.filter(isVisibleToolBlock) ?? []}
          assistantActions={assistantActions}
          onArtifactPrompt={onArtifactPrompt}
        />
      )
    }
    // system/developer prompts are plumbing, not conversation — never shown
    default:
      return null
  }
})
