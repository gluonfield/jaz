import { Copy, Reply, X } from 'lucide-react'
import { createContext, type MouseEvent, useContext, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { replyExcerpt } from '@/lib/reply'
import type { ReplyTarget } from '@/lib/sendMessage'
import { useCopyAction } from '@/lib/useCopyAction'
import { MarkdownText } from './MarkdownText'

// What a thread offers its messages: `start` begins a reply where the person
// can send one, `jump` goes to the message a reply names.
export const ReplyActions = createContext<{
  start?: (target: ReplyTarget) => void
  jump: (id: string) => void
} | null>(null)

// A message's part in replies. `target` goes on its element: the key replies
// find it by, and Reply and Copy on right-click. `start` is for its hover
// button; both are absent where the thread takes no replies.
export function useMessageReply(anchor: string | undefined, role: ReplyTarget['role'], text: string) {
  const begin = useContext(ReplyActions)?.start
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const selected = useRef(false)
  const { copy } = useCopyAction(text)
  const start = anchor && text && begin ? () => begin({ id: anchor, role, text: replyExcerpt(text) }) : undefined
  const run = (action: () => void) => () => {
    setMenu(null)
    action()
  }
  return {
    start,
    target: {
      'data-reply-anchor': anchor,
      // macOS selects the word under a right-click before the menu opens, so
      // what counts is the selection the press began with.
      onMouseDown: () => {
        selected.current = !window.getSelection()?.isCollapsed
      },
      // Text the person selected, a link, an image and a touch keep the
      // platform's own menu.
      onContextMenu: (event: MouseEvent) => {
        const { nativeEvent, target } = event
        const touch = nativeEvent instanceof PointerEvent && nativeEvent.pointerType === 'touch'
        if (!start || selected.current || touch || (target instanceof Element && target.closest('a, img'))) return
        event.preventDefault()
        window.getSelection()?.removeAllRanges()
        setMenu({ x: event.clientX, y: event.clientY })
      },
    },
    menu: menu && start ? (
      <ContextMenu point={menu} onClose={() => setMenu(null)}>
        <MenuRow onClick={run(start)}>
          <span className="flex items-center gap-2">
            <Reply size={13} />
            Reply
          </span>
        </MenuRow>
        <MenuRow onClick={run(() => void copy())}>
          <span className="flex items-center gap-2">
            <Copy size={13} />
            Copy
          </span>
        </MenuRow>
      </ContextMenu>
    ) : null,
  }
}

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
