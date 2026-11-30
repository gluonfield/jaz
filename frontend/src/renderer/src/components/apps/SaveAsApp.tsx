import { Bookmark, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useSavedApp, type AppBundle } from '@/components/apps/useSavedApp'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { MenuRow, Popover } from '@/components/ui/Popover'
import type { JazApp } from '@/lib/api/apps'

// Saves a thread's document or artifact as an app. Once saved it says so, and
// opens a menu that updates the app or removes it. bundle is read at the click,
// so the app gets what the reader shows then. compact is the icon alone.
export function SaveAsApp({ threadId, sourceKey, bundle, compact = false, onSaved }: {
  threadId?: string
  sourceKey: string
  bundle: () => AppBundle
  compact?: boolean
  onSaved?: (app: JazApp) => void
}) {
  const saved = useSavedApp(threadId, sourceKey, onSaved)
  const [open, setOpen] = useState(false)
  const isSaved = Boolean(saved.app)
  const label = isSaved ? 'Saved as app' : 'Save as app'
  const icon = <Bookmark size={compact ? 14 : 12} fill={isSaved ? 'currentColor' : 'none'} aria-hidden />
  const control = {
    disabled: saved.pending,
    'aria-haspopup': isSaved ? 'menu' as const : undefined,
    'aria-expanded': isSaved ? open : undefined,
    onClick: () => (isSaved ? setOpen((value) => !value) : saved.save(bundle())),
  }
  return (
    <Popover open={open && isSaved} onClose={() => setOpen(false)} placement="below" align="end" trigger={compact ? (
      <IconButton size="sm" aria-label={label} title={label} className={isSaved ? 'text-ink' : ''} {...control}>{icon}</IconButton>
    ) : (
      <Button size="sm" variant="ghost" {...control}>{icon}{label}</Button>
    )}>
      <div role="menu" aria-label={label}>
        <MenuRow role="menuitem" autoFocus onClick={() => {
          setOpen(false)
          saved.save(bundle())
        }}>
          <span className="flex items-center gap-2"><RefreshCw size={15} aria-hidden />Update app</span>
        </MenuRow>
        <MenuRow role="menuitem" onClick={() => {
          setOpen(false)
          saved.remove()
        }}>
          <span className="flex items-center gap-2"><Trash2 size={15} aria-hidden />Remove from Apps</span>
        </MenuRow>
      </div>
    </Popover>
  )
}
