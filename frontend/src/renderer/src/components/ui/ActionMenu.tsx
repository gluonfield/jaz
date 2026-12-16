import { type LucideIcon, MoreHorizontal } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { ContextMenu, MenuRow, Popover } from '@/components/ui/Popover'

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

// A button opening a menu named for what it acts on, showing "…" unless given
// its own face. Its rows are given the way to close it.
export function MenuButton({ label, className, face, children }: { label: string; className?: string; face?: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const trigger = { 'aria-label': label, title: label, 'aria-haspopup': 'menu', 'aria-expanded': open, className, onClick: () => setOpen((value) => !value) } as const
  return (
    <Popover open={open} onClose={close} placement="below" align="end" trigger={face
      ? <button type="button" {...trigger}>{face}</button>
      : <IconButton size="sm" {...trigger}><MoreHorizontal size={15} /></IconButton>}>
      <div role="menu" aria-label={label} ref={focusFirstRow}>{children(close)}</div>
    </Popover>
  )
}

function ActionRows({ actions, onClose }: { actions: MenuAction[]; onClose: () => void }) {
  const safe = actions.filter((action) => !action.danger)
  const danger = actions.filter((action) => action.danger)
  return (
    <>
      {safe.map((action) => <ActionRow key={action.label} action={action} onClose={onClose} />)}
      {danger.length ? (
        <div role="none" className={safe.length ? 'mt-1 border-t border-border/60 pt-1' : undefined}>
          {danger.map((action) => <ActionRow key={action.label} action={action} onClose={onClose} />)}
        </div>
      ) : null}
    </>
  )
}

export function ActionMenu({ label, actions, className }: { label: string; actions: MenuAction[]; className?: string }) {
  return (
    <MenuButton label={label} className={className}>
      {(close) => <ActionRows actions={actions} onClose={close} />}
    </MenuButton>
  )
}

// The same actions as a right-click / press-and-hold menu, opened at `point`.
export function ActionContextMenu({ label, actions, point, onClose }: { label: string; actions: MenuAction[]; point: { x: number; y: number } | null; onClose: () => void }) {
  return point ? (
    <ContextMenu point={point} onClose={onClose}>
      <div role="menu" aria-label={label}>
        <ActionRows actions={actions} onClose={onClose} />
      </div>
    </ContextMenu>
  ) : null
}
