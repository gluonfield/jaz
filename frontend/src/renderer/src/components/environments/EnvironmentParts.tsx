import { Info, Pencil } from 'lucide-react'
import { useState, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { Collapse } from '@/components/ui/Collapse'

export function InfoHint({ text }: { text: string }) {
  return (
    <span title={text} className="grid shrink-0 place-items-center text-ink-3">
      <Info size={13} aria-label={text} />
    </span>
  )
}

export function Section({ title, info, action, children }: {
  title: string
  info?: string
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <section>
      <div className="mb-1.5 flex min-h-7 items-center gap-1.5">
        <h3 className="text-[13px] font-medium text-ink">{title}</h3>
        {info ? <InfoHint text={info} /> : null}
        <span className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  )
}

// The side panel is itself the surface tone, so its cards are a tint of ink.
export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`overflow-hidden rounded-card bg-ink/[0.04] ${className}`}>{children}</div>
}

const rowLabel = 'flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-ink'

export function Row({ label, info, children }: { label: string; info?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-3 border-t border-border px-3 py-2 first:border-t-0">
      <span className={rowLabel}>
        <span className="truncate">{label}</span>
        {info ? <InfoHint text={info} /> : null}
      </span>
      {children}
    </div>
  )
}

// A row that shows a value's summary and opens its editor underneath.
export function EditRow({ label, info, summary, children }: {
  label: string
  info?: string
  summary: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-border first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors duration-150 hover:bg-ink/[0.04]"
      >
        <span className={rowLabel}>
          <span className="truncate">{label}</span>
          {info ? <InfoHint text={info} /> : null}
        </span>
        <span className="max-w-[55%] truncate text-[12.5px] text-ink-3">{summary}</span>
        <Pencil size={13} className="shrink-0 text-ink-3" aria-hidden />
      </button>
      <Collapse open={open}>
        <div className="space-y-1.5 px-3 pb-3">{children}</div>
      </Collapse>
    </div>
  )
}

export function TextArea({ mono, className = '', ...props }: { mono?: boolean } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      spellCheck={!mono}
      className={`block w-full resize-y rounded-control bg-bg px-3 py-2 text-ink ring-1 ring-border outline-none transition duration-150 placeholder:text-ink-3 focus:ring-primary ${mono ? 'font-mono text-[12px] leading-5' : 'text-[13px]'} ${className}`}
      {...props}
    />
  )
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-[12px] text-ink-3">{children}</p>
}
