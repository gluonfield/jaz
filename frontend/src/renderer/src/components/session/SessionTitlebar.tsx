import { type ReactNode, useMemo, useState } from 'react'
import { Network, PanelsTopLeft } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { Popover } from '@/components/ui/Popover'
import { SidePanelControl } from '@/components/session/SidePanelControl'
import type { useSidePanelState } from '@/components/session/SidePanelState'
import { SidePanelTabs } from '@/components/session/SidePanelTabs'
import { TokenStats } from '@/components/session/TokenStats'
import { CloudThreadControls } from '@/components/session/CloudThreadControls'
import { ThreadShareButton } from '@/components/share/ThreadShareButton'
import { sessionLabel } from '@/components/sidebar/SessionRow'
import { RuntimeBadge } from '@/components/sidebar/RuntimeBadge'
import type { PluginView, Session } from '@/lib/api/types'
import { useTitlebarActions, useTitlebarSlot } from '@/lib/titlebar'

// An owner's titlebar identity, given whether the Overview panel is open and how to toggle it.
export type TitlebarHeader = (details: { open: boolean; onToggle: () => void }) => ReactNode

export function SessionTitlebar({ session, isMobile, panel, header, overviewLabel, pluginViews, swarmAvailable }: {
  session: Session
  isMobile: boolean
  panel: ReturnType<typeof useSidePanelState>
  header?: TitlebarHeader
  overviewLabel?: string
  pluginViews?: PluginView[]
  swarmAvailable?: boolean
}) {
  const { open, mode, tabs, activeTab, selectTab, reorderTabs, closeTab, addTab, openDiff, openView, duplicateTab, tabMenu, toggleMode } = panel
  const activeId = activeTab?.id
  const [viewsOpen, setViewsOpen] = useState(false)
  const openOverview = useMemo(
    () => () => {
      if (!open || mode !== 'overview') toggleMode('overview')
    },
    [mode, open, toggleMode],
  )
  const slot = useMemo(() => header ? header({ open: open && mode === 'overview', onToggle: () => toggleMode('overview') }) : <>
    {isMobile && open && mode === 'tabs' ? (
      <h1 className="truncate text-[14px] font-semibold text-ink">Side panel</h1>
    ) : (
      <>
        <h1 title={sessionLabel(session)} className="min-w-0 truncate text-[14px] font-semibold tracking-[-0.018em] text-ink">{sessionLabel(session)}</h1>
        <RuntimeBadge session={session} truncate className="hidden! max-w-36 shrink-0 md:inline-flex!" />
        <TokenStats session={session} />
      </>
    )}
    <CloudThreadControls session={session} onOpenDiff={openDiff} onOpenOverview={openOverview} />
  </>, [header, isMobile, open, mode, toggleMode, openDiff, openOverview, session])
  useTitlebarSlot(slot)
  // On desktop the open panel's own header carries its tabs and controls.
  const actions = useMemo(() => {
    const views = pluginViews?.length ? <Popover open={viewsOpen} onClose={() => setViewsOpen(false)} placement="below" align="end" trigger={
      <button type="button" aria-label="Plugin views" title="Plugin views" aria-expanded={viewsOpen} onClick={() => setViewsOpen((value) => !value)} className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-ink-2 hover:bg-surface hover:text-ink"><PanelsTopLeft size={14} /></button>
    }><div role="menu">{pluginViews.map((view) => <button key={`${view.reference}:${view.file}`} type="button" role="menuitem" className="block w-full rounded-lg px-3 py-2 text-left text-sm text-ink hover:bg-surface-2" onClick={() => {
      openView({ kind: 'plugin-view', view })
      setViewsOpen(false)
    }}>{view.title}</button>)}</div></Popover> : null
    const swarm = swarmAvailable ? <IconButton size="sm" aria-label="Swarm overview" title="Swarm overview" aria-pressed={open && mode === 'tabs' && activeId === 'swarm'} onClick={() => addTab('swarm')}><Network size={15} /></IconButton> : null
    const share = <ThreadShareButton id={session.id} ownerUserId={session.owner_user_id} changedAt={session.updated_at} />
    const control = <SidePanelControl open={open} mode={mode} overviewLabel={overviewLabel} onToggle={toggleMode} />
    if (!isMobile) {
      return <div className="flex items-center gap-1">{share}{views}{swarm}{open ? null : control}</div>
    }
    return (
      <div className="flex min-w-0 items-center gap-1" style={{ width: open && mode === 'tabs' ? '100%' : undefined }}>
        {open && mode === 'tabs' ? <SidePanelTabs
          tabs={tabs}
          activeId={activeId}
          onSelect={selectTab}
          onReorder={reorderTabs}
          onClose={closeTab}
          onAdd={addTab}
          onDuplicate={duplicateTab}
          tabMenu={tabMenu}
        /> : null}
        {share}
        {views}
        {swarm}
        {control}
      </div>
    )
  }, [session.id, session.owner_user_id, session.updated_at, pluginViews, swarmAvailable, viewsOpen, openView, open, mode, isMobile, tabs, activeId, overviewLabel, selectTab, reorderTabs, closeTab, addTab, duplicateTab, tabMenu, toggleMode])
  useTitlebarActions(actions)
  return null
}
