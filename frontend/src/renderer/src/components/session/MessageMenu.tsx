import { Copy, Reply } from 'lucide-react'
import { type MouseEvent, useContext, useRef, useState } from 'react'
import { ContextMenu, MenuRow } from '@/components/ui/Popover'
import { type Reaction, reactionMessageId } from '@/lib/reactions'
import { replyExcerpt } from '@/lib/reply'
import type { ReplyTarget } from '@/lib/sendMessage'
import { useCopyAction } from '@/lib/useCopyAction'
import { ReactionActions, ReactionPicker, ReactionPills } from './Reactions'
import { ReplyActions } from './Reply'

const NO_REACTIONS: Reaction[] = []

// A message's part in replies and reactions. `target` goes on its element: the
// key replies find it by, and the menu on right-click. `reply` and `react` are
// for its hover buttons, `react` opening the same menu under its button; each
// is absent where the thread does not take it. `pills` shows the reactions the
// message has.
export function useMessageMenu(anchor: string | undefined, role: ReplyTarget['role'], text: string, reactions = NO_REACTIONS) {
  const begin = useContext(ReplyActions)?.start
  const toggle = useContext(ReactionActions)
  const [menu, setMenu] = useState<{ x: number; y: number; more: boolean } | null>(null)
  const selected = useRef(false)
  const { copy } = useCopyAction(text)
  const reply = anchor && text && begin ? () => begin({ id: anchor, role, text: replyExcerpt(text) }) : undefined
  const pick = anchor && toggle ? (emoji: string) => toggle(reactionMessageId(anchor), emoji, reactions) : undefined
  const run = (action: () => void) => () => {
    setMenu(null)
    action()
  }
  return {
    reply,
    react: pick
      ? (event: MouseEvent) => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect()
          setMenu({ x: left, y: bottom + 6, more: false })
        }
      : undefined,
    target: {
      'data-reply-anchor': anchor,
      // Keeps the hover buttons showing while the pointer is on the menu.
      'data-menu-open': menu ? '' : undefined,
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
        if (!(reply || pick) || selected.current || touch || (target instanceof Element && target.closest('a, img'))) return
        event.preventDefault()
        window.getSelection()?.removeAllRanges()
        setMenu({ x: event.clientX, y: event.clientY, more: false })
      },
    },
    menu: menu ? (
      <ContextMenu point={menu} onClose={() => setMenu(null)}>
        {pick ? (
          // A new point lets the menu fit itself to the window again once it grows.
          <ReactionPicker
            reactions={reactions}
            more={menu.more}
            onMore={() => setMenu({ ...menu, more: !menu.more })}
            onPick={(emoji) => {
              setMenu(null)
              pick(emoji)
            }}
          />
        ) : null}
        {reply ? (
          <MenuRow onClick={run(reply)}>
            <span className="flex items-center gap-2">
              <Reply size={13} />
              Reply
            </span>
          </MenuRow>
        ) : null}
        <MenuRow onClick={run(() => void copy())}>
          <span className="flex items-center gap-2">
            <Copy size={13} />
            Copy
          </span>
        </MenuRow>
      </ContextMenu>
    ) : null,
    pills: reactions.length ? <ReactionPills reactions={reactions} onToggle={pick} /> : null,
  }
}
