import { Copy, Ellipsis, Reply } from 'lucide-react'
import { type MouseEvent, useContext, useRef, useState } from 'react'
import { CopyToggleIcon } from '@/components/ui/CopyToggleIcon'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { type Reaction, reactionMessageId } from '@/lib/reactions'
import { replyExcerpt } from '@/lib/reply'
import type { ReplyTarget } from '@/lib/sendMessage'
import { useCopyAction } from '@/lib/useCopyAction'
import { ReactionActions, ReactionPicker, ReactionPills } from '@/components/session/Reactions'
import { ReplyActions } from '@/components/session/Reply'

// `anchor` is the key replies and reactions name the message by; one still on
// its way to the server has none.
interface Message {
  anchor?: string
  role: ReplyTarget['role']
  text: string
  reactions: Reaction[]
}

const NO_REACTIONS: Reaction[] = []

// The hit area reaches 8px to each side and 12px above and below.
const BUTTON = "relative grid size-4 shrink-0 cursor-pointer place-items-center rounded text-ink-3/60 transition-[color,transform,opacity] duration-150 before:absolute before:-inset-x-2 before:-inset-y-3 before:content-[''] hover:text-ink active:scale-[0.96] pointer-fine:opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 aria-expanded:text-ink"

// What the thread lets the reader do with a message, each absent where the
// thread does not take it.
function useMessageOffers({ anchor, role, text, reactions }: Message) {
  const begin = useContext(ReplyActions)?.start
  const toggle = useContext(ReactionActions)
  return {
    reply: anchor && text && begin ? () => begin({ id: anchor, role, text: replyExcerpt(text) }) : undefined,
    react: anchor && toggle ? (emoji: string) => toggle(reactionMessageId(anchor), emoji, reactions) : undefined,
  }
}

// What a message's menu holds: reactions, Reply and Copy.
export function MessageMenuRows({ message, onCopy, onClose }: { message: Message; onCopy: () => void; onClose: () => void }) {
  const { reply, react } = useMessageOffers(message)
  const closing = <Args extends unknown[]>(action: (...args: Args) => void) => (...args: Args) => {
    onClose()
    action(...args)
  }
  return (
    <>
      {react ? <ReactionPicker reactions={message.reactions} onPick={closing(react)} /> : null}
      {react && message.text ? <div role="separator" className="mx-2.5 my-1 h-px bg-border/70" /> : null}
      {reply ? (
        <MenuRow onClick={closing(reply)}>
          <span className="flex items-center gap-2">
            <Reply size={13} />
            Reply
          </span>
        </MenuRow>
      ) : null}
      {message.text ? (
        <MenuRow onClick={closing(onCopy)}>
          <span className="flex items-center gap-2">
            <Copy size={13} />
            Copy
          </span>
        </MenuRow>
      ) : null}
    </>
  )
}

// A message's menu. `target` goes on the message's element: the key replies
// find it by, and the menu on right-click. `button` opens the same menu under
// itself and is absent where the menu would hold nothing. `pills` shows the
// reactions the message has.
export function useMessageMenu(anchor: string | undefined, role: ReplyTarget['role'], text: string, reactions = NO_REACTIONS) {
  const message = { anchor, role, text, reactions }
  const { reply, react } = useMessageOffers(message)
  const [menu, setMenu] = useState<{ x: number; y: number; align?: 'end' } | null>(null)
  const selected = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  const { copied, copy } = useCopyAction(text)
  return {
    target: {
      'data-reply-anchor': anchor,
      // macOS selects the word under a right-click before the menu opens, so
      // what counts is the selection the press began with.
      onMouseDown: () => {
        selected.current = !window.getSelection()?.isCollapsed
      },
      // Text the person selected, a link, an image and a touch keep the
      // platform's own menu, as does a message the thread takes nothing on.
      onContextMenu: (event: MouseEvent) => {
        const { nativeEvent, target } = event
        const touch = nativeEvent instanceof PointerEvent && nativeEvent.pointerType === 'touch'
        if (!(reply || react) || selected.current || touch || (target instanceof Element && target.closest('a, img'))) return
        event.preventDefault()
        window.getSelection()?.removeAllRanges()
        setMenu({ x: event.clientX, y: event.clientY })
      },
    },
    button: text || react ? (
      <button
        ref={button}
        type="button"
        aria-label="Message actions"
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        onClick={() => {
          const { left, right, bottom } = button.current!.getBoundingClientRect()
          // The person's own messages end at the right, so their menu does too.
          setMenu(menu ? null : role === 'user' ? { x: right, y: bottom + 6, align: 'end' } : { x: left, y: bottom + 6 })
        }}
        className={BUTTON}
      >
        <CopyToggleIcon copied={copied} idle={<Ellipsis size={16} aria-hidden />} />
      </button>
    ) : null,
    menu: menu ? (
      <ContextMenu point={menu} align={menu.align} opener={button} onClose={() => setMenu(null)}>
        <MessageMenuRows message={message} onCopy={() => void copy()} onClose={() => setMenu(null)} />
      </ContextMenu>
    ) : null,
    pills: reactions.length ? <ReactionPills reactions={reactions} onToggle={react} /> : null,
  }
}
