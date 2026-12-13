import { motion } from 'motion/react'
import type { ReactNode } from 'react'

// The system switch of macOS and iOS: a white knob on a green or gray track.
export function SwitchTrack({ checked, compact = false }: { checked: boolean; compact?: boolean }) {
  return (
    <span
      aria-hidden
      className={`relative inline-flex shrink-0 items-center rounded-full transition-colors duration-150 ${
        compact ? 'h-4 w-7' : 'h-5 w-9'
      } ${checked ? 'bg-switch-on' : 'bg-switch-off'}`}
    >
      <motion.span
        layout
        transition={{ type: 'spring', stiffness: 500, damping: 34 }}
        className={`absolute rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.2),0_1px_1px_rgb(0_0_0/0.1)] ${
          compact ? 'size-3' : 'size-4'
        } ${checked ? 'right-0.5' : 'left-0.5'}`}
      />
    </span>
  )
}

export function Switch({
  checked,
  onChange,
  disabled,
  'aria-label': ariaLabel,
  className = '',
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  'aria-label'?: string
  className?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex shrink-0 cursor-pointer rounded-full disabled:cursor-default disabled:opacity-50 ${className}`}
    >
      <SwitchTrack checked={checked} />
    </button>
  )
}

// A button that is itself the switch: a full-width menu row, or inline, a toolbar pill as wide as its label.
export function SwitchRow({
  icon,
  label,
  title,
  checked,
  disabled,
  inline = false,
  onChange,
}: {
  icon?: ReactNode
  label: string
  title?: string
  checked: boolean
  disabled?: boolean
  inline?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex h-7 items-center rounded-full duration-150 enabled:hover:bg-surface-2 disabled:cursor-default disabled:opacity-50 ${
        inline
          ? 'shrink-0 cursor-pointer gap-1.5 pr-1.5 pl-2.5 text-[12px] font-medium transition-[background-color,color,scale] enabled:hover:text-ink enabled:active:scale-[0.96]'
          : 'w-full gap-2 px-2.5 text-left text-[13px] transition-colors'
      } ${checked ? 'text-ink' : 'text-ink-2'}`}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <SwitchTrack checked={checked} compact />
    </button>
  )
}
