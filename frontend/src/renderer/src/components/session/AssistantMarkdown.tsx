import { CopyMessageButton, MESSAGE_ACTION_ROW, MessageActions } from '@/components/session/MessageActions'
import { MessageMarkdown } from '@/components/session/MessageMarkdown'
import { PreviewSuggestions } from '@/components/session/PreviewSuggestion'

export function AssistantMarkdown({
  text,
  createdAt,
  showCopy = true,
}: {
  text: string
  createdAt?: string
  showCopy?: boolean
}) {
  return (
    <div className="group/message flex min-w-0 flex-col items-start gap-1">
      <MessageMarkdown text={text} />
      <PreviewSuggestions text={text} />
      {showCopy && text
        ? <MessageActions button={<CopyMessageButton text={text} />} createdAt={createdAt} />
        : <div className={MESSAGE_ACTION_ROW} />}
    </div>
  )
}
