import { MessageActions } from '@/components/session/MessageActions'
import { MessageMarkdown } from './MessageMarkdown'
import { PreviewSuggestions } from './PreviewSuggestion'
import { useMessageReply } from './Reply'

export function AssistantMarkdown({
  text,
  createdAt,
  showCopy = true,
  anchor,
}: {
  text: string
  createdAt?: string
  showCopy?: boolean
  // The key a reply names this message by. Folded and still-streaming text,
  // which shows no actions, takes none.
  anchor?: string
}) {
  const reply = useMessageReply(showCopy ? anchor : undefined, 'assistant', text)
  return (
    <div {...reply.target} className="group/message flex min-w-0 flex-col items-start gap-1">
      <MessageMarkdown text={text} />
      <PreviewSuggestions text={text} />
      {showCopy ? <MessageActions text={text} createdAt={createdAt} onReply={reply.start} /> : null}
      {reply.menu}
    </div>
  )
}
