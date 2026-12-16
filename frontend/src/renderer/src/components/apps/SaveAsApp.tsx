import { Bookmark, RefreshCw, Trash2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useSavedApp, type AppBundle } from '@/components/apps/useSavedApp'
import { ActionRow, focusFirstRow, MenuButton } from '@/components/ui/ActionMenu'
import { IconButton } from '@/components/ui/IconButton'
import { Popover } from '@/components/ui/Popover'
import type { JazApp } from '@/lib/api/apps'

// A thread's document or widget as an artifact. bundle is read when it is
// saved, so the artifact gets what is shown then.
export type AppSource = { sourceKey: string; bundle: () => AppBundle }

// The rows that save a source as an artifact, or say it is one and update or remove it.
function SavedAppRows({ saved, bundle, onClose }: { saved: ReturnType<typeof useSavedApp>; bundle: () => AppBundle; onClose: () => void }) {
  const save = () => saved.save(bundle())
  if (!saved.app) return <ActionRow action={{ label: 'Save as artifact', icon: Bookmark, disabled: saved.pending, onSelect: save }} onClose={onClose} />
  return (
    <div role="group" aria-label="Saved as artifact">
      <p aria-hidden className="flex h-7 items-center gap-2 px-2.5 text-[12px] text-ink-3">
        <Bookmark size={13} fill="currentColor" className="shrink-0" />Saved as artifact
      </p>
      <ActionRow action={{ label: 'Update artifact', icon: RefreshCw, disabled: saved.pending, onSelect: save }} onClose={onClose} />
      <ActionRow action={{ label: 'Remove from Artifacts', icon: Trash2, danger: true, disabled: saved.pending, onSelect: saved.remove }} onClose={onClose} />
    </div>
  )
}

// A panel's "…" menu, whose last rows save what the panel shows as an artifact.
export function SaveAsAppMenu({ label, threadId, source, children }: { label: string; threadId?: string; source: AppSource; children?: (close: () => void) => ReactNode }) {
  const saved = useSavedApp(threadId, source.sourceKey)
  return (
    <MenuButton label={label}>
      {(close) => (
        <>
          {children?.(close)}
          <div role="none" className={children ? 'mt-1 border-t border-border/60 pt-1' : undefined}>
            <SavedAppRows saved={saved} bundle={source.bundle} onClose={close} />
          </div>
        </>
      )}
    </MenuButton>
  )
}

// A bookmark that saves a widget shown in a thread as an artifact. Once saved
// it is filled, and opens the rows that update or remove the artifact.
export function SaveAsApp({ threadId, source, onSaved }: { threadId?: string; source: AppSource; onSaved?: (app: JazApp) => void }) {
  const saved = useSavedApp(threadId, source.sourceKey, onSaved)
  const [open, setOpen] = useState(false)
  const label = saved.app ? 'Saved as artifact' : 'Save as artifact'
  return (
    <Popover open={open && Boolean(saved.app)} onClose={() => setOpen(false)} placement="below" align="end" trigger={
      <IconButton size="sm" aria-label={label} title={label} className={saved.app ? 'text-ink' : ''} disabled={saved.pending}
        aria-haspopup={saved.app ? 'menu' : undefined} aria-expanded={saved.app ? open : undefined}
        onClick={() => (saved.app ? setOpen((value) => !value) : saved.save(source.bundle()))}>
        <Bookmark size={14} fill={saved.app ? 'currentColor' : 'none'} aria-hidden />
      </IconButton>
    }>
      <div role="menu" aria-label={label} ref={focusFirstRow}>
        <SavedAppRows saved={saved} bundle={source.bundle} onClose={() => setOpen(false)} />
      </div>
    </Popover>
  )
}
