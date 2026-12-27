import { createContext, type ReactNode } from 'react'

// On desktop a thread's side panel floats as its own card beside the content
// card: `slot` is where it mounts and `row` is the width the two share.
export const SidePanelSlot = createContext<{
  slot: HTMLDivElement | null
  row: HTMLDivElement | null
  expansion?: { expanded: boolean; setExpanded: (expanded: boolean) => void }
  collapseSidebar?: () => void
}>({ slot: null, row: null })

// Changes to the window controls only need to reach the expanded panel's header.
export const SidePanelNavigation = createContext<ReactNode>(null)
