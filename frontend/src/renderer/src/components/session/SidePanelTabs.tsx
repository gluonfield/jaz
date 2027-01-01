import { AppWindow, Box, Copy, PencilRuler, Network, Presentation, FileSpreadsheet, FileText, FileType, FolderGit2, Globe, LayoutDashboard, MessageCirclePlus, MessagesSquare, Plus, RotateCw, Terminal, X, type LucideIcon } from 'lucide-react'
import { motion, Reorder } from 'motion/react'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppIcon } from '@/components/apps/AppIcon'
import { CopyPathMenuRow } from '@/components/session/FileActions'
import { ActionRow } from '@/components/ui/ActionMenu'
import { IconButton } from '@/components/ui/IconButton'
import { ContextMenu } from '@/components/ui/Popover'
import { Favicon } from '@/components/ui/Favicon'
import { documentFormat, isMarkdownPath } from '@shared/fileReader'
import { useBrowserSessions } from '@/lib/browserSessions'
import { useContextMenuTrigger } from '@/lib/hooks/useContextMenuTrigger'
import type { NewSidePanelTab, SidePanelTab } from '@/lib/sidePanelTabs'
import type { TabMenuRows } from '@/components/session/SidePanelState'

export const TAB_TYPES = {
  new: { label: 'New tab', icon: Plus },
  thread: { label: 'Thread', icon: MessagesSquare },
  file: { label: 'Files', icon: FileText },
  'side-chat': { label: 'Side chat', icon: MessageCirclePlus },
  preview: { label: 'Browser', icon: Globe },
  terminal: { label: 'Terminal', icon: Terminal },
  diff: { label: 'Code diff', icon: FolderGit2 },
  swarm: { label: 'Swarm', icon: Network },
  canvas: { label: 'Canvas', icon: PencilRuler },
  widget: { label: 'Widget', icon: LayoutDashboard },
  'published-app': { label: 'Artifact', icon: AppWindow },
  environment: { label: 'Cloud environment', icon: Box },
}

export function KindIcon({ kind, path = '' }: { kind: keyof typeof TAB_TYPES; path?: string }) {
  const format = documentFormat(path)
  if (format === 'pptx') return <Presentation size={14} className="shrink-0 text-orange-600 dark:text-orange-400" aria-hidden />
  if (format === 'spreadsheet') return <FileSpreadsheet size={14} className="shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
  const Icon = format === 'docx' ? FileType : TAB_TYPES[kind].icon
  return <Icon size={14} className="shrink-0 text-ink-3" aria-hidden />
}

function tabLabel(tab: SidePanelTab) {
  switch (tab.kind) {
    case 'app': return tab.file?.name ?? tab.app.title
    case 'view': return tab.view.title
    case 'widget': return tab.widget.title || TAB_TYPES.widget.label
    case 'published-app': return tab.app.title
    case 'thread': return tab.title || TAB_TYPES.thread.label
    default: return TAB_TYPES[tab.kind].label
  }
}

function fadeClippedEdges(strip: HTMLDivElement) {
  const end = strip.scrollWidth - strip.clientWidth
  const left = strip.scrollLeft > 0 ? 'transparent, black 12px' : 'black'
  const right = strip.scrollLeft < end - 1 ? 'black calc(100% - 12px), transparent' : 'black'
  strip.style.maskImage = end > 0 ? `linear-gradient(to right, ${left}, ${right})` : ''
}

export function SidePanelTabs({ tabs, activeId, onSelect, onReorder, onClose, onAdd, onDuplicate, tabMenu }: {
  tabs: SidePanelTab[]
  activeId?: string
  onSelect: (id: string) => void
  onReorder: (ids: string[]) => void
  onClose: (id: string) => void
  onAdd: (tab: NewSidePanelTab, after?: string) => void
  onDuplicate: (id: string) => void
  // The rows a tab's body adds to its menu.
  tabMenu: (id: string) => TabMenuRows | undefined
}) {
  const sessions = useBrowserSessions()
  const browsers = useSyncExternalStore(sessions.subscribe, sessions.getSnapshot)
  const list = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ point: { x: number; y: number }; id: string | null; rows?: TabMenuRows } | null>(null)
  const menuTriggers = useContextMenuTrigger((point, target) => {
    const id = target.getAttribute('data-tab-id')
    setMenu({ point, id, rows: id ? tabMenu(id) : undefined })
  })
  const menuIndex = tabs.findIndex((tab) => tab.id === menu?.id)
  const menuTab = tabs[menuIndex]
  const menuBrowser = browsers.find((browser) => browser.id === menuTab?.id)
  const menuPath = menuTab?.kind === 'file' || menuTab?.kind === 'app' ? menuTab.file?.path : undefined
  useLayoutEffect(() => {
    const strip = list.current
    const active = strip?.querySelector('[aria-selected="true"]')?.parentElement
    if (!strip || !active) return
    const reveal = () => {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      fadeClippedEdges(strip)
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    return () => observer.disconnect()
  }, [activeId, tabs.length])
  const focusTab = (id: string) => {
    onSelect(id)
    requestAnimationFrame(() => document.getElementById(`panel-tab-${id}`)?.focus())
  }
  const closeTabs = (closing: SidePanelTab[]) => {
    closing.forEach((tab) => onClose(tab.id))
    requestAnimationFrame(() => {
      const selected = list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
      const target = selected ?? list.current?.parentElement?.querySelector<HTMLButtonElement>('[aria-label="New tab"]')
      target?.focus()
    })
  }
  const closeMenu = () => setMenu(null)
  const menuRow = (icon: LucideIcon, label: string, onSelect: () => void) => <ActionRow onClose={closeMenu} action={{ label, icon, onSelect }} />
  return (
    <div className="flex h-11 min-w-0 flex-1 items-center gap-1 px-1">
      <Reorder.Group as="div" axis="x" values={tabs.map((tab) => tab.id)} onReorder={onReorder} layoutScroll ref={list}
        role="tablist" aria-label="Side panel tabs" onScroll={(event) => fadeClippedEdges(event.currentTarget)}
        className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [-webkit-app-region:no-drag]">
        {tabs.map((tab, index) => {
          const label = tabLabel(tab)
          const browser = browsers.find((entry) => entry.id === tab.id)
          const target = browser?.target
          const title = tab.kind === 'file' ? tab.file?.path.split(/[\\/]/).pop() || label : target?.title || target?.displayUrl || label
          const active = activeId === tab.id
          return (
            <Reorder.Item as="div" value={tab.id} key={tab.id} data-tab-id={tab.id} {...menuTriggers} layout="position" transition={{ layout: { duration: 0 } }} dragMomentum={false} className={`group relative flex h-7 min-w-[min(100%,6.5rem)] max-w-full select-none items-center overflow-hidden rounded-full transition-[background-color,color,box-shadow] duration-150 pointer-coarse:h-10 ${active ? 'bg-list-hover font-medium text-ink' : 'text-ink-2 hover:bg-list-hover hover:text-ink'}`}>
              <motion.button
                id={`panel-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`panel-body-${tab.id}`}
                aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                tabIndex={active ? 0 : -1}
                title={tab.kind === 'file' ? tab.file && isMarkdownPath(tab.file.path) ? title : tab.file?.path || title : target?.displayUrl || title}
                onTap={() => onSelect(tab.id)}
                onKeyDown={(event) => {
                  if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                    event.preventDefault()
                    const destination = index + (event.key === 'ArrowLeft' ? -1 : 1)
                    if (destination >= 0 && destination < tabs.length) {
                      const ids = tabs.map((tab) => tab.id)
                      ids.splice(destination, 0, ids.splice(index, 1)[0])
                      onReorder(ids)
                      requestAnimationFrame(() => document.getElementById(`panel-tab-${tab.id}`)?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
                    }
                    return
                  }
                  const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
                    : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
                      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
                  if (next >= 0) {
                    event.preventDefault()
                    focusTab(tabs[next].id)
                  } else if (event.key === 'Delete') {
                    event.preventDefault()
                    closeTabs([tab])
                  } else if (event.key === ' ') {
                    event.preventDefault()
                    onSelect(tab.id)
                  }
                }}
                className="flex h-7 min-w-0 max-w-44 touch-none overflow-hidden cursor-grab items-center gap-2 rounded-full pl-2.5 pr-1 text-xs active:cursor-grabbing pointer-coarse:h-10"
              >
                {tab.kind === 'preview' ? <Favicon url={browser?.popup ? '' : target?.displayUrl || ''} iconUrl={target?.favicon} />
                  : tab.kind === 'app' ? <span className="shrink-0 text-ink-3"><AppIcon app={tab.app} size={14} /></span>
                    : tab.kind === 'view' ? <LayoutDashboard size={14} className="shrink-0 text-ink-3" aria-hidden />
                      : <KindIcon kind={tab.kind} path={tab.kind === 'file' ? tab.file?.path : undefined} />}
                <span className="min-w-0 truncate">{title}</span>
              </motion.button>
              <button type="button" aria-label={`Close ${title}`} title={`Close ${title}`} onPointerDownCapture={(event) => event.stopPropagation()} onClick={() => closeTabs([tab])} className={`mr-0.5 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-ink-3 transition-[background-color,color,opacity,scale] duration-150 hover:bg-list-hover hover:text-ink active:scale-[0.96] pointer-coarse:mr-0 pointer-coarse:size-10 ${active ? '' : 'pointer-fine:opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}`}>
                <X size={12} />
              </button>
            </Reorder.Item>
          )
        })}
      </Reorder.Group>
      <IconButton size="sm" className="rounded-lg! pointer-coarse:size-10!" aria-label="New tab" title="New tab" onClick={() => {
        onAdd('new')
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#panel-body-new input')?.focus())
      }}>
        <Plus size={15} />
      </IconButton>
      {menu && menuTab ? (
        <ContextMenu point={menu.point} onClose={closeMenu}>
          <div role="menu" aria-label="Tab actions">
            {menuTab.kind === 'preview' ? <>
              {menuRow(Plus, 'New tab to the right', () => onAdd('preview', menuTab.id))}
              {menuBrowser?.target.sourceUrl && menuRow(RotateCw, 'Reload', () => sessions.reload(menuTab.id))}
              {!menuBrowser?.popup && menuRow(Copy, 'Duplicate', () => onDuplicate(menuTab.id))}
              <div className="my-1 h-px bg-border/70" />
            </> : null}
            {menuPath && <CopyPathMenuRow path={menuPath} onClose={closeMenu} />}
            {menu.rows ? <>
              {menu.rows(closeMenu)}
              <div className="my-1 h-px bg-border/70" />
            </> : null}
            {menuRow(X, 'Close', () => closeTabs([menuTab]))}
            {tabs.length > 1 && menuRow(X, 'Close other tabs', () => closeTabs(tabs.filter((tab) => tab !== menuTab)))}
            {menuIndex < tabs.length - 1 && menuRow(X, 'Close tabs to the right', () => closeTabs(tabs.slice(menuIndex + 1)))}
          </div>
        </ContextMenu>
      ) : null}
    </div>
  )
}
