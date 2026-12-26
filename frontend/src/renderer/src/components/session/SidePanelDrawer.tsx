import { spring } from 'motion'
import { motion, useReducedMotion } from 'motion/react'
import { useContext, useLayoutEffect, type CSSProperties, type ReactNode } from 'react'
import { SidebarAnchor } from '@/components/sidebar/SidebarLayout'
import { SidePanelExpansion } from '@/lib/sidePanelSlot'
import { HorizontalResizeHandle } from '@/components/ui/HorizontalResizeHandle'
import type { useSidePanelState } from '@/components/session/SidePanelState'

export const panelSpring = { stiffness: 400, damping: 36 }
const widthTransition = `width ${spring({ ...panelSpring, keyframes: [0, 1] })}`

export function SidePanelDrawer({ panel, isMobile, children }: {
  panel: ReturnType<typeof useSidePanelState>
  isMobile: boolean
  children: ReactNode
}) {
  const reducedMotion = useReducedMotion()
  const { expanded, setExpanded } = useContext(SidePanelExpansion) ?? {}
  useLayoutEffect(() => {
    if (panel.open) return () => setExpanded?.(false)
  }, [panel.open, setExpanded])

  // Keep the split column in flow. Only its card stretches to the workspace
  // row, so the thread never rewraps or loses its scroll position.
  return <motion.div
    style={{
      '--split-width': panel.widthStyle,
      width: isMobile ? undefined : panel.open ? 'var(--split-width)' : 0,
      transition: isMobile || panel.resizing || reducedMotion ? 'none' : widthTransition,
    } as CSSProperties}
    className={`${expanded ? '' : 'relative'} h-full shrink-0 max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:z-shell max-sm:w-full! max-sm:overflow-hidden`}
    inert={!panel.open}
    aria-hidden={!panel.open}
    initial={false}
    animate={{ x: isMobile && !panel.open ? '100%' : 0 }}
    transition={panel.resizing || reducedMotion ? { duration: 0 } : { type: 'spring', ...panelSpring }}
  >
    {panel.resizable && !expanded ? <HorizontalResizeHandle
      label="Resize side panel"
      width={panel.width}
      minWidth={panel.minWidth}
      maxWidth={panel.maxWidth}
      disabled={isMobile || !panel.open}
      onResizeStart={() => panel.setResizing(true)}
      onResize={panel.resize}
      onResizeEnd={() => panel.setResizing(false)}
    /> : null}
    <SidePanelCard open={panel.open} expanded={expanded}>{children}</SidePanelCard>
  </motion.div>
}

// Desktop: a side panel floats as its own card beside the content card; the
// card clips its contents while the panel's width animates.
export function SidePanelCard({ open, expanded, children }: { open: boolean; expanded?: boolean; children: ReactNode }) {
  return (
    <SidebarAnchor data-framer-portal-id="side-panel" layout className={`h-full sm:pr-2 sm:pb-2 ${expanded ? 'absolute inset-0 motion-safe:animate-[expand-panel_200ms_ease-out]' : ''}`}>
      <div className={`h-full overflow-hidden bg-surface transition-opacity duration-200 sm:rounded-[13px] sm:shadow-xs ${open ? '' : 'sm:opacity-0'}`}>
        {children}
      </div>
    </SidebarAnchor>
  )
}
