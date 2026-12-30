import type { ReactNode } from 'react'

export function SettingsHeader({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children?: ReactNode
}) {
  return (
    <header>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h1 className="text-lg leading-8 font-semibold text-ink">{title}</h1>
        {children}
      </div>
      {description ? <p className="text-pretty text-[13px] text-ink-2">{description}</p> : null}
    </header>
  )
}

// The borderless settings card. Jaz's design language delineates regions by
// filled surface tone, not outlines — so the card is just `bg-surface` on the
// page `bg`, never a ring or border. Owning that here keeps every settings
// section consistent and makes a resting border impossible to reintroduce.
// Padding, `overflow-hidden`, and layout come from the caller via `className`.
export function SettingsCard({
  className = '',
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return <div className={`rounded-card bg-surface ${className}`}>{children}</div>
}

// One label/control row inside a card. Rows stack with hairline dividers.
export function SettingsRow({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-ink/8 px-4 py-3 first:border-t-0">
      <div className="min-w-0 grow basis-48">
        <p className="text-[13px] font-medium text-ink">{title}</p>
        {description ? <p className="mt-0.5 text-pretty text-[12px] text-ink-2">{description}</p> : null}
      </div>
      <div className="flex max-w-full items-center">{children}</div>
    </div>
  )
}
