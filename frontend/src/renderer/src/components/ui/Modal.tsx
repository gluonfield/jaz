import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Dialog, type DialogProps } from '@/components/ui/Dialog'
import { IconButton } from '@/components/ui/IconButton'

const SIZES = {
  sm: 'w-full max-w-md',
  md: 'w-full max-w-lg',
  lg: 'w-full max-w-2xl',
  wide: 'w-full max-w-3xl',
} as const

export function Modal({
  open,
  onClose,
  title,
  description,
  icon,
  headerAccessory,
  footer,
  children,
  size = 'md',
  chromeless = false,
  className = '',
}: DialogProps & {
  description?: ReactNode
  icon?: ReactNode
  // Sits on the title row, right-aligned before the close button — e.g. a
  // step trail next to the heading.
  headerAccessory?: ReactNode
  footer?: ReactNode
  size?: keyof typeof SIZES
  // Drop the standard header and body padding so the children own the full
  // panel surface (e.g. a full-bleed hero). Close stays as a floating control.
  chromeless?: boolean
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      className={`flex max-h-[calc(100dvh-2rem)] ${SIZES[size]} flex-col overflow-hidden rounded-card bg-bg shadow-raised sm:max-h-[calc(100dvh-3rem)] ${className}`}
    >
      {chromeless ? (
        <IconButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3 top-3 z-10 bg-bg/60 backdrop-blur-sm"
        >
          <X size={16} />
        </IconButton>
      ) : (
        <header className="flex items-start gap-3 px-5 py-4">
          {icon ? (
            <div className="grid size-9 shrink-0 place-items-center rounded-control bg-surface-2 text-ink-2">
              {icon}
            </div>
          ) : null}
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-ink">{title}</h2>
            {description ? (
              <p className="mt-0.5 text-[13px] text-ink-2">{description}</p>
            ) : null}
          </div>
          {headerAccessory ? (
            <div className="shrink-0 self-center">{headerAccessory}</div>
          ) : null}
          <IconButton
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1.5 -mt-1"
          >
            <X size={16} />
          </IconButton>
        </header>
      )}

      <div className={`min-h-0 flex-1 overflow-y-auto ${chromeless ? '' : 'px-5 py-5'}`}>
        {children}
      </div>

      {footer ? (
        <footer className="flex items-center justify-between gap-3 px-5 py-3">
          {footer}
        </footer>
      ) : null}
    </Dialog>
  )
}
