import { createContext } from 'react'
import type { PublishedAppRef } from '@/lib/sidePanelTabs'

// ArtifactPanel is the thread's side panel as an inline widget sees it: where
// the artifact saved from the widget opens beside the chat.
export const ArtifactPanelContext = createContext<{
  openPublishedApp: (app: PublishedAppRef) => void
} | null>(null)
