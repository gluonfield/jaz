import type { FileReference } from '@shared/fileReader'
import type { ArtifactEvent, PluginView, PresentationEvent, MCPAppEvent, MCPEntrypoint } from '@/lib/api/types'
import type { OpenedFile } from '@/lib/mcpAppFiles'

export function fileTabId(file: FileReference) {
  return file.inputId ? `upload:${file.inputId}` : `file:${file.path}`
}

export type PanelView = PluginView
export type PanelPresentation = Extract<PresentationEvent, { kind: 'plugin-view' | 'canvas' }>
export const isPanelPresentation = (view?: PresentationEvent): view is PanelPresentation => view?.kind === 'plugin-view' || view?.kind === 'canvas'

export type CanvasTarget = { page: string; item?: string; navigationKey?: string }

export type SidePanelTab =
  | { id: string; kind: 'new' | 'preview' | 'terminal' | 'side-chat' | 'swarm' }
  | { id: string; kind: 'thread'; threadId: string; title: string }
  | { id: string; kind: 'canvas'; target?: CanvasTarget }
  | { id: string; kind: 'diff'; repo?: string }
  | { id: string; kind: 'file'; file: FileReference | null }
  // An app tab shows a thread app, a file's viewer, or the call an inline view opened larger.
  | { id: string; kind: 'app'; app: Pick<MCPEntrypoint, 'server_id' | 'tool' | 'title' | 'icon'>; file?: OpenedFile; call?: Pick<MCPAppEvent, 'arguments' | 'result'> }
  // A view tab shows a plugin's view, drawn from a file in the thread's folder.
  | { id: string; kind: 'view'; view: PanelView }
  | { id: string; kind: 'widget'; widget: ArtifactEvent }
  | { id: string; kind: 'published-app'; app: PublishedAppRef }
  // The editor of the Cloud environment a setup thread is building.
  | { id: string; kind: 'environment'; environmentId: string }
export type PublishedAppRef = { id: string; title: string }
type PublishedAppTab = Extract<SidePanelTab, { kind: 'published-app' }>
export type ThreadContentTab = Extract<SidePanelTab, { kind: 'canvas' | 'published-app' }>
export type DetailTab = Extract<SidePanelTab, { kind: 'published-app' | 'thread' | 'widget' }>
export type NewSidePanelTab = 'new' | 'file' | 'side-chat' | 'swarm' | 'preview' | 'terminal' | 'diff' | MCPEntrypoint | ThreadContentTab | DetailTab
export type SidePanelMode = 'tabs' | 'overview'
export const OVERVIEW_PANEL_WIDTH = 300

export type SidePanelTabs = { tabs: SidePanelTab[]; activeId: string | null; dismissedViews?: string[] }
export type SidePanelTabAction =
  | { type: 'open'; tab: SidePanelTab; after?: string }
  | { type: 'select' | 'close'; id: string }
  | { type: 'restore'; tabs: SidePanelTab[] }
  | { type: 'reorder'; ids: string[] }

export function sidePanelTabs(state: SidePanelTabs, action: SidePanelTabAction): SidePanelTabs {
  if (action.type === 'restore') {
    const restored = action.tabs.filter((tab) => !state.dismissedViews?.includes(tab.id))
    const replacements = new Map(restored.map((tab) => [tab.id, tab]))
    return {
      ...state,
      tabs: [...state.tabs.map((tab) => replacements.get(tab.id) ?? tab), ...restored.filter((tab) => !state.tabs.some((current) => current.id === tab.id))],
      activeId: state.activeId ?? restored[0]?.id ?? null,
    }
  }
  if (action.type === 'reorder') {
    const order = new Map(action.ids.map((id, index) => [id, index]))
    return {
      ...state,
      tabs: state.tabs.toSorted((a, b) => (order.get(a.id) ?? state.tabs.length) - (order.get(b.id) ?? state.tabs.length)),
    }
  }
  if (action.type === 'open') {
    const { tab } = action
    // A showing New tab gives its place to whatever opens next; a file replaces the empty picker.
    const blank = !action.after && tab.kind !== 'new' && state.tabs.find((current) => current.id === state.activeId)?.kind === 'new' ? state.activeId : null
    const after = state.tabs.findIndex((current) => current.id === (blank ?? action.after))
    const tabs = state.tabs.some((current) => current.id === tab.id)
      ? state.tabs.map((current) => current.id === tab.id ? tab : current)
      : state.tabs.toSpliced(after < 0 ? state.tabs.length : after + 1, 0, tab)
    return {
      ...state,
      ...(state.dismissedViews?.includes(tab.id) && { dismissedViews: state.dismissedViews.filter((id) => id !== tab.id) }),
      tabs: tabs.filter((current) => current.id !== blank && (tab.kind !== 'file' || !tab.file || current.kind !== 'file' || current.file)),
      activeId: tab.id,
    }
  }
  const index = state.tabs.findIndex((tab) => tab.id === action.id)
  if (index < 0) {
    return state
  }
  if (action.type === 'select') {
    return { ...state, activeId: action.id }
  }
  const tabs = state.tabs.filter((tab) => tab.id !== action.id)
  return {
    ...state,
    ...(state.tabs[index].kind === 'view' && { dismissedViews: [...(state.dismissedViews ?? []), action.id] }),
    tabs,
    activeId: state.activeId === action.id ? tabs[Math.min(index, tabs.length - 1)]?.id ?? null : state.activeId,
  }
}

export function threadTab({ id, title }: { id: string; title: string }): Extract<SidePanelTab, { kind: 'thread' }> {
  return { id: `thread:${id}`, kind: 'thread', threadId: id, title }
}

export function publishedAppTab(app: PublishedAppRef): PublishedAppTab {
  return { id: `published-app:${app.id}`, kind: 'published-app', app: { id: app.id, title: app.title } }
}

export function environmentTab(environmentId: string): Extract<SidePanelTab, { kind: 'environment' }> {
  return { id: 'environment', kind: 'environment', environmentId }
}

export function pluginViewTab(view: PluginView): Extract<SidePanelTab, { kind: 'view' }> {
  return { id: pluginViewId(view), kind: 'view', view: view.reference ? { ...view, widget_code: '' } : view }
}

function pluginViewId(view: PluginView): string {
  return `view:${JSON.stringify([view.reference ?? '', view.file])}`
}

export function refreshPluginTabs(tabs: SidePanelTab[], views: PluginView[]): SidePanelTab[] {
  const byId = new Map(views.map((view) => [pluginViewId(view), view]))
  return tabs.map((tab) => {
    if (tab.kind !== 'view' || !tab.view.reference) return tab
    const view = byId.get(tab.id)
    return view && view !== tab.view ? { ...tab, view } : tab
  })
}
