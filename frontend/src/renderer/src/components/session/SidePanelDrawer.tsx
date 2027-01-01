import { spring } from 'motion'
import { motion, useReducedMotion } from 'motion/react'
import { useContext, useLayoutEffect, type ReactNode } from 'react'
import { HorizontalResizeHandle } from '@/components/ui/HorizontalResizeHandle'
import { SidePanelExpansion } from '@/lib/sidePanelSlot'
import type { useSidePanelState } from '@/components/session/SidePanelState'

export const panelSpring = { stiffness: 400, damping: 36 }
const widthTransition = `width ${spring({ ...panelSpring, keyframes: [0, 1] })}`

export function SidePanelDrawer({ panel, isMobile, details, children }: {
  panel: ReturnType<typeof useSidePanelState>
  details?: boolean
  isMobile: boolean
  children: ReactNode
}) {
  const botDetails = details && panel.mode === 'overview'
  const reducedMotion = useReducedMotion()
  const { expanded, setExpanded } = useContext(SidePanelExpansion) ?? {}
  useLayoutEffect(() => {
    if (!panel.embedded && panel.open && setExpanded) return () => setExpanded(false)
  }, [panel.embedded, panel.open, setExpanded])

  if (panel.embedded) {
    return panel.open && (
      <SidePanelExpansion value={null}>
        <div className="absolute inset-0 z-10 flex flex-col overflow-hidden bg-bg">{children}</div>
      </SidePanelExpansion>
    )
  }
  const width = botDetails ? 'clamp(240px, 100% - 360px, 532px)' : panel.widthStyle

  // Keep the split column in flow. Only its card stretches to the workspace
  // row, so the thread never rewraps or loses its scroll position.
  return <motion.div
    style={{
      width: isMobile ? undefined : panel.open ? width : 0,
      transition: isMobile || panel.resizing || reducedMotion ? 'none' : widthTransition,
    }}
    className={`${expanded ? '' : 'relative'} h-full shrink-0 max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:z-shell max-sm:w-full! max-sm:overflow-hidden`}
    inert={!panel.open}
    aria-hidden={!panel.open}
    initial={false}
    animate={{ x: isMobile && !panel.open ? '100%' : 0 }}
    transition={panel.resizing || reducedMotion ? { duration: 0 } : { type: 'spring', ...panelSpring }}
  >
    {panel.mode === 'tabs' && !expanded ? <HorizontalResizeHandle
      label="Resize side panel"
      width={panel.width}
      minWidth={panel.minWidth}
      maxWidth={panel.maxWidth}
      disabled={isMobile || !panel.open}
      onResizeStart={() => panel.setResizing(true)}
      onResize={panel.resize}
      onResizeEnd={() => panel.setResizing(false)}
    /> : null}
    <SidePanelCard open={panel.open} expanded={expanded} details={botDetails}>{children}</SidePanelCard>
  </motion.div>
}

// Desktop: a side panel floats as its own card beside the content card; the
// card clips its contents while the panel's width animates.
export function SidePanelCard({ open, expanded, details, children }: { open: boolean; expanded?: boolean; details?: boolean; children: ReactNode }) {
  return (
    <div className={`h-full sm:pr-3 sm:pb-3 ${expanded ? 'absolute inset-0 motion-safe:animate-[expand-panel_150ms_ease-out]' : ''}`}>
      <div className={`panel-card h-full overflow-hidden bg-bg transition-opacity duration-200 ${details ? 'sm:rounded-[16px]' : 'sm:rounded-[14px]'} sm:shadow-(--shadow-workspace) motion-reduce:transition-none ${open ? '' : 'sm:opacity-0'}`}>
        {children}
      </div>
    </div>
  )
}
