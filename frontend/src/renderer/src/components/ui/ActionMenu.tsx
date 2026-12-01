import { type LucideIcon, MoreHorizontal } from 'lucide-react'
import { useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { MenuRow, Popover } from '@/components/ui/Popover'

// `danger` actions destroy something; the menu keeps them last, apart from the rest.
export type MenuAction = { label: string; icon?: LucideIcon; danger?: boolean; onSelect: () => void }

// A "…" button opening a menu of actions, named for what the actions act on.
export function ActionMenu({ label, actions, className }: { label: string; actions: MenuAction[]; className?: string }) {
  const [open, setOpen] = useState(false)
  const row = ({ label, icon: Icon, danger, onSelect }: MenuAction) => (
    <MenuRow key={label} role="menuitem" onClick={() => {
      setOpen(false)
      onSelect()
    }}>
      <span className={`flex items-center gap-2 ${danger ? 'text-danger' : ''}`}>
        {Icon ? <Icon size={13} className="shrink-0" aria-hidden /> : null}
        {label}
      </span>
    </MenuRow>
  )
  const safe = actions.filter((action) => !action.danger)
  const danger = actions.filter((action) => action.danger)
  return (
    <Popover open={open} onClose={() => setOpen(false)} placement="below" align="end" trigger={
      <IconButton size="sm" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)} className={className}>
        <MoreHorizontal size={15} />
      </IconButton>
    }>
      <div role="menu" aria-label={label}>
        {safe.map(row)}
        {danger.length ? (
          <div role="none" className={safe.length ? 'mt-1 border-t border-border/60 pt-1' : undefined}>
            {danger.map(row)}
          </div>
        ) : null}
      </div>
    </Popover>
  )
}
