import type { ReactNode } from 'react'
import { hasTime, messageTime } from '@/lib/format/time'

// What sits with a message: the button that opens its menu, always there, and
// the time it was sent while the pointer is on it. `mine` keeps the button at
// the right, where the person's own messages end.
export function MessageActions({ button, createdAt, mine = false }: { button: ReactNode; createdAt?: string; mine?: boolean }) {
  return (
    <div className={`mt-0.5 flex items-center gap-3 text-[12px] text-ink-3 ${mine ? 'flex-row-reverse' : ''}`}>
      {button}
      {hasTime(createdAt) ? (
        <time dateTime={createdAt} title={new Date(createdAt).toLocaleString()} className="opacity-0 transition-opacity duration-150 group-hover/message:opacity-100">
          {messageTime(createdAt)}
        </time>
      ) : null}
    </div>
  )
}
