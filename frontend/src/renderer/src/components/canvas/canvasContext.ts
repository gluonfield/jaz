import { useStore } from '@xyflow/react'
import { createContext, useContext, useSyncExternalStore, type CSSProperties } from 'react'
import type { CanvasItem, CanvasPatch, CanvasView } from '@/lib/api/canvas'
import type { Rect } from './board'

export interface CanvasBoard {
  sessionId: string
  cloudRunId?: string
  view: CanvasView
  theme: string
  setFocused: (id: string | null) => void
  setEditing: (id: string | null) => void
  commit: (change: CanvasPatch) => void
  // Puts a new item on the board, with the connectors that come with it.
  add: (item: CanvasItem & Rect, edges?: Partial<CanvasItem>[]) => void
  // Copies the selection beside itself.
  duplicate: () => void
  prompt: (text: string) => void
}

export interface CanvasUIState {
  focused: string | null
  // When the agent last changed each item, so it can flash.
  flash: Record<string, number>
  editing: string | null
  dropTarget: string | null
  connectSource: string | null
}

// Fast-changing transient board UI state lives outside CanvasContext so nodes
// subscribe with narrow per-id selectors instead of re-rendering the whole board.
export class CanvasUIStore {
  private state: CanvasUIState = {
    focused: null,
    flash: {},
    editing: null,
    dropTarget: null,
    connectSource: null,
  }
  private listeners = new Set<() => void>()

  get = (): CanvasUIState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  patch(changes: Partial<CanvasUIState>): void {
    const next: CanvasUIState = {
      focused: changes.focused !== undefined ? changes.focused : this.state.focused,
      flash: changes.flash !== undefined ? changes.flash : this.state.flash,
      editing: changes.editing !== undefined ? changes.editing : this.state.editing,
      dropTarget: changes.dropTarget !== undefined ? changes.dropTarget : this.state.dropTarget,
      connectSource: changes.connectSource !== undefined ? changes.connectSource : this.state.connectSource,
    }
    if (
      next.focused === this.state.focused &&
      next.flash === this.state.flash &&
      next.editing === this.state.editing &&
      next.dropTarget === this.state.dropTarget &&
      next.connectSource === this.state.connectSource
    ) {
      return
    }
    this.state = next
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export const CanvasContext = createContext<CanvasBoard | null>(null)
export const CanvasUIContext = createContext<CanvasUIStore | null>(null)

export const useCanvas = () => useContext(CanvasContext)!

export function useCanvasUI<T>(select: (state: CanvasUIState) => T): T {
  const store = useContext(CanvasUIContext)!
  return useSyncExternalStore(store.subscribe, () => select(store.get()), () => select(store.get()))
}

export function useSingleSelection(id: string): boolean {
  return useStore((state) => !state.userSelectionActive && !!state.nodeLookup.get(id)?.selected && !state.nodes.some((node) => node.selected && node.id !== id))
}

// Only screen-sized controls need zoom. Inheriting it from the board would
// invalidate every card's styles on every pinch frame.
export function useZoomStyle(active = true): CSSProperties {
  const zoom = useStore((state) => active ? state.transform[2] : 1)
  return { '--canvas-zoom': zoom } as CSSProperties
}
