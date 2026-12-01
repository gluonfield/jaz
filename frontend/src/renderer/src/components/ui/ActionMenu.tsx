import { type LucideIcon, MoreHorizontal } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { MenuRow, Popover } from '@/components/ui/Popover'

// `danger` actions destroy something; the menu keeps them last, apart from the rest.
export type MenuAction = { label: string; icon?: LucideIcon; danger?: boolean; disabled?: boolean; onSelect: () => void }

// Opening a menu puts the keyboard on its first row.
export function focusFirstRow(menu: HTMLElement | null) {
  menu?.querySelector<HTMLElement>('[role="menuitem"]:enabled')?.focus()
}

export function ActionRow({ action: { label, icon: Icon, danger, disabled, onSelect }, onClose }: { action: MenuAction; onClose: () => void }) {
  return (
    <MenuRow role="menuitem" disabled={disabled} onClick={() => {
      onClose()
      onSelect()
    }}>
      <span className={`flex items-center gap-2 ${danger ? 'text-danger' : ''}`}>
        {Icon ? <Icon size={13} className="shrink-0" aria-hidden /> : null}
        {label}
      </span>
    </MenuRow>
  )
}

// A "…" button opening a menu named for what it acts on. Its rows are given
// the way to close it.
export function MenuButton({ label, className, children }: { label: string; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <Popover open={open} onClose={close} placement="below" align="end" trigger={
      <IconButton size="sm" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)} className={className}>
        <MoreHorizontal size={15} />
      </IconButton>
    }>
      <div role="menu" aria-label={label} ref={focusFirstRow}>{children(close)}</div>
    </Popover>
  )
}

export function ActionMenu({ label, actions, className }: { label: string; actions: MenuAction[]; className?: string }) {
  const safe = actions.filter((action) => !action.danger)
  const danger = actions.filter((action) => action.danger)
  return (
    <MenuButton label={label} className={className}>
      {(close) => (
        <>
          {safe.map((action) => <ActionRow key={action.label} action={action} onClose={close} />)}
          {danger.length ? (
            <div role="none" className={safe.length ? 'mt-1 border-t border-border/60 pt-1' : undefined}>
              {danger.map((action) => <ActionRow key={action.label} action={action} onClose={close} />)}
            </div>
          ) : null}
        </>
      )}
    </MenuButton>
  )
}
