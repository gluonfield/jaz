import { MessageActions } from '@/components/session/MessageActions'
import type { Reaction } from '@/lib/reactions'
import { MessageMarkdown } from './MessageMarkdown'
import { PreviewSuggestions } from './PreviewSuggestion'
import { useMessageMenu } from './MessageMenu'

export function AssistantMarkdown({
  text,
  createdAt,
  showCopy = true,
  anchor,
  reactions,
}: {
  text: string
  createdAt?: string
  showCopy?: boolean
  // The key a reply names this message by. Folded and still-streaming text,
  // which shows no actions, takes none.
  anchor?: string
  reactions?: Reaction[]
}) {
  const menu = useMessageMenu(showCopy ? anchor : undefined, 'assistant', text, reactions)
  return (
    <div {...menu.target} className="group/message flex min-w-0 flex-col items-start gap-1">
      <MessageMarkdown text={text} />
      <PreviewSuggestions text={text} />
      {menu.pills}
      {showCopy ? <MessageActions text={text} createdAt={createdAt} onReply={menu.reply} onReact={menu.react} /> : null}
      {menu.menu}
    </div>
  )
}
