import { Reply, SmilePlus } from 'lucide-react'
import type { MouseEvent } from 'react'
import { CopyToggleIcon } from '@/components/ui/CopyToggleIcon'
import { hasTime, messageTime } from '@/lib/format/time'
import { useCopyAction } from '@/lib/useCopyAction'

// Neighbours sit 16px apart, so the hit area reaches 8px to each side and 12px
// above and below.
const ACTION = "group relative grid size-4 shrink-0 cursor-pointer place-items-center rounded transition-[color,transform] duration-150 before:absolute before:-inset-x-2 before:-inset-y-3 before:content-[''] hover:text-ink active:scale-[0.96]"

export function MessageActions({ text, createdAt, onReply, onReact }: { text: string; createdAt?: string; onReply?: () => void; onReact?: (event: MouseEvent) => void }) {
  const { copied, copy } = useCopyAction(text)
  return (
    <div className="pointer-events-none mt-0.5 flex items-center gap-4 text-[12px] text-ink-3 opacity-0 group-hover/message:pointer-events-auto group-hover/message:opacity-100 has-focus-visible:pointer-events-auto has-focus-visible:opacity-100 group-data-menu-open/message:pointer-events-auto group-data-menu-open/message:opacity-100">
      {onReact ? (
        <button type="button" aria-label="React" title="React" onClick={onReact} className={ACTION}>
          <SmilePlus size={14} />
        </button>
      ) : null}
      {onReply ? (
        <button type="button" aria-label="Reply" title="Reply" onClick={onReply} className={ACTION}>
          <Reply size={14} />
        </button>
      ) : null}
      {text ? (
        <button
          type="button"
          aria-label={copied ? 'Copied message as Markdown' : 'Copy message as Markdown'}
          title={copied ? 'Copied' : 'Copy message as Markdown'}
          onClick={() => void copy()}
          className={ACTION}
        >
          <CopyToggleIcon copied={copied} />
        </button>
      ) : null}
      {hasTime(createdAt) ? (
        <time dateTime={createdAt} title={new Date(createdAt).toLocaleString()}>
          {messageTime(createdAt)}
        </time>
      ) : null}
    </div>
  )
}
