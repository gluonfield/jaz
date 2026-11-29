import { Reply, X } from 'lucide-react'
import { createContext, useContext } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import type { ReplyTarget } from '@/lib/sendMessage'
import { MarkdownText } from './MarkdownText'

// What a thread offers its messages: `start` begins a reply where the person
// can send one, `jump` goes to the message a reply names.
export const ReplyActions = createContext<{
  start?: (target: ReplyTarget) => void
  jump: (id: string) => void
} | null>(null)

// The message a sent one answers, above it. It leads back to that message
// while the thread still holds it.
export function ReplyQuote({ reply }: { reply: ReplyTarget }) {
  const jump = useContext(ReplyActions)?.jump
  return (
    <button
      type="button"
      disabled={!jump || !reply.id}
      onClick={() => jump?.(reply.id)}
      className="flex max-w-[84%] min-w-0 items-center gap-1.5 px-1 text-[12px] text-ink-3 transition-colors duration-150 enabled:cursor-pointer enabled:hover:text-ink"
    >
      <Reply size={12} className="shrink-0" aria-hidden />
      <span className="sr-only">In reply to</span>
      <span className="truncate">
        <MarkdownText text={reply.text} />
      </span>
    </button>
  )
}

// The reply the next message will carry, across the top of the composer.
export function ReplyBar({ reply, onCancel }: { reply: ReplyTarget; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-2 pl-2.5 text-[13px] text-ink-3">
      <Reply size={14} className="shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 truncate">
        <span className="sr-only">Replying to </span>
        <MarkdownText text={reply.text} />
      </p>
      <IconButton variant="ghost" size="xs" aria-label="Cancel reply" title="Cancel reply (Esc)" onClick={onCancel}>
        <X size={13} />
      </IconButton>
    </div>
  )
}
