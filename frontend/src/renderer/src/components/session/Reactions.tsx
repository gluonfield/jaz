import { useQueryClient } from '@tanstack/react-query'
import { SmilePlus } from 'lucide-react'
import { createContext, useCallback, useState } from 'react'
import { useToast } from '@/components/ui/toast'
import { setMessageReaction } from '@/lib/api/canonicalThreads'
import { applyMessageReactions, type Reaction, toggledReactions } from '@/lib/reactions'

const QUICK_REACTIONS = ['❤️', '👍', '👎', '‼️', '😂', '✅']

const MORE_REACTIONS = [
  '😀', '😄', '😁', '😊', '🙂', '😉', '😍', '🥰',
  '😘', '😎', '🤩', '🥳', '🤗', '🤔', '🫡', '🤝',
  '😅', '🤣', '😇', '😌', '😴', '🙃', '😐', '🙄',
  '😬', '😮', '😳', '🥺', '😢', '😭', '😤', '😡',
  '🤯', '😱', '🤐', '🤫', '🫠', '🤷', '🤦', '💀',
  '👏', '🙌', '🙏', '💪', '👌', '🤞', '✌️', '👀',
  '👋', '🫶', '💯', '🔥', '✨', '🎉', '🚀', '⭐',
  '💡', '🎯', '🏆', '💰', '📌', '🧠', '⏳', '🐛',
  '❓', '❗', '⚠️', '🚫', '❌', '➕', '➖', '💔',
  '🧡', '💛', '💚', '💙', '💜', '🖤', '☕', '🍀',
]

// Gives the reader's emoji to a message, or takes it back, given the reactions
// the message shows now. Absent where the thread takes no reactions.
export const ReactionActions = createContext<((messageId: string, emoji: string, shown: Reaction[]) => void) | null>(null)

// The change shows at once and settles on what the server kept.
export function useReactToMessage(sessionId: string) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useCallback((messageId: string, emoji: string, shown: Reaction[]) => {
    const show = (reactions: Reaction[]) => applyMessageReactions(queryClient, sessionId, { message_id: messageId, reactions })
    const mine = shown.some((reaction) => reaction.emoji === emoji && reaction.reacted_by_me)
    show(toggledReactions(shown, emoji))
    setMessageReaction(sessionId, messageId, emoji, mine ? 'remove' : 'add').then(
      (saved) => show(saved.reactions),
      (error: Error) => {
        show(shown)
        toast(`Couldn't save the reaction: ${error.message}`, 'danger')
      },
    )
  }, [queryClient, sessionId, toast])
}

const EMOJI = 'grid cursor-pointer place-items-center rounded-full leading-none transition-[background-color,transform] duration-150 hover:bg-surface-2 active:scale-[0.96] aria-pressed:bg-primary-soft'

// The top of a message's menu: the usual six, and the rest behind the last button.
export function ReactionPicker({ reactions, onPick }: { reactions: Reaction[]; onPick: (emoji: string) => void }) {
  const [more, setMore] = useState(false)
  const mine = new Set(reactions.flatMap((reaction) => (reaction.reacted_by_me ? [reaction.emoji] : [])))
  const button = (emoji: string, size: string) => (
    <button key={emoji} type="button" aria-label={`React with ${emoji}`} aria-pressed={mine.has(emoji)} onClick={() => onPick(emoji)} className={`${EMOJI} ${size}`}>
      {emoji}
    </button>
  )
  return (
    <div className="mb-1 w-64">
      <div className="flex items-center justify-between">
        {QUICK_REACTIONS.map((emoji) => button(emoji, 'size-9 text-[20px]'))}
        <button type="button" aria-label="More emoji" aria-expanded={more} onClick={() => setMore(!more)} className={`${EMOJI} size-9 text-ink-3 hover:text-ink aria-expanded:bg-surface-2 aria-expanded:text-ink`}>
          <SmilePlus size={18} />
        </button>
      </div>
      {more ? (
        <div className="scrollbar-quiet mt-1 grid max-h-48 grid-cols-8 overflow-y-auto">
          {MORE_REACTIONS.map((emoji) => button(emoji, 'size-8 text-[18px]'))}
        </div>
      ) : null}
    </div>
  )
}

// A message's reactions, under it. The reader's own are tinted and a click
// takes one back or joins in; without `onToggle` they only show.
export function ReactionPills({ reactions, onToggle }: { reactions: Reaction[]; onToggle?: (emoji: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {reactions.map((reaction) => (
        <button
          key={reaction.emoji}
          type="button"
          disabled={!onToggle}
          aria-pressed={reaction.reacted_by_me}
          aria-label={`${reaction.emoji} ${reaction.count}`}
          onClick={() => onToggle?.(reaction.emoji)}
          className="flex h-6 items-center gap-1 rounded-full bg-surface px-2 text-[12px] text-ink-2 tabular-nums ring-1 ring-border transition-[background-color,transform] duration-150 enabled:cursor-pointer enabled:hover:bg-surface-2 enabled:active:scale-[0.96] aria-pressed:bg-primary-soft aria-pressed:text-ink aria-pressed:ring-primary/30"
        >
          <span className="text-[13px] leading-none">{reaction.emoji}</span>
          {reaction.count > 1 ? reaction.count : null}
        </button>
      ))}
    </div>
  )
}
