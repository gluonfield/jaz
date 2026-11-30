import type { ReactNode } from 'react'
import { CopyToggleIcon } from '@/components/ui/CopyToggleIcon'
import { hasTime, messageTime } from '@/lib/format/time'
import { useCopyAction } from '@/lib/useCopyAction'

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

export function CopyMessageButton({ text }: { text: string }) {
  const { copied, copy } = useCopyAction(text)
  const label = copied ? 'Copied' : 'Copy'
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => void copy()}
      className="group relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-md transition-[background-color,transform] duration-150 before:absolute before:-inset-1.5 before:content-[''] hover:bg-surface-2 active:scale-[0.96]"
    >
      <CopyToggleIcon copied={copied} />
    </button>
  )
}
