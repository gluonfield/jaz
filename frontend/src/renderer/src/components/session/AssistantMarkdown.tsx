import { CopyMessageButton, MessageActions } from '@/components/session/MessageActions'
import { MessageMarkdown } from '@/components/session/MessageMarkdown'
import { PreviewSuggestions } from '@/components/session/PreviewSuggestion'

export type AssistantActions = 'hidden' | 'pending' | 'ready'

export function AssistantMarkdown({
  text,
  createdAt,
  assistantActions = 'ready',
}: {
  text: string
  createdAt?: string
  assistantActions?: AssistantActions
}) {
  return (
    <div className={`group/message flex min-w-0 flex-col items-start gap-1 ${assistantActions === 'pending' ? 'after:mt-0.5 after:min-h-7' : ''}`}>
      <MessageMarkdown text={text} />
      <PreviewSuggestions text={text} />
      {assistantActions === 'ready' && text ? <MessageActions button={<CopyMessageButton text={text} />} createdAt={createdAt} /> : null}
    </div>
  )
}
