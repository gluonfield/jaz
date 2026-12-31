import { createContext, type ReactElement } from 'react'

// On desktop a thread's side panel floats as its own card beside the content
// card: `slot` is where it mounts and `row` is the width the two share.
export const SidePanelSlot = createContext<{
  slot: HTMLDivElement | null
  row: HTMLDivElement | null
  collapseSidebar?: () => void
}>({ slot: null, row: null })

// Only the drawer and its header subscribe. Changing the thread's file-link
// callbacks on expansion would reparse every Markdown message.
export const SidePanelExpansion = createContext<{
  expanded: boolean
  setExpanded: (expanded: boolean) => void
  navigation: ReactElement
} | null>(null)
