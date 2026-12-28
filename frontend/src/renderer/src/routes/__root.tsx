import {
  Outlet,
  createRootRoute,
  useNavigate,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { motion, useReducedMotion } from 'motion/react'
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { ConnectOverlay } from '@/components/connection/ConnectOverlay'
import { CommandPalette } from '@/components/search/CommandPalette'
import { isSettingsSection, type SettingsSection } from '@/components/settings/sections'
import { MCPApps } from '@/components/apps/MCPAppFrame'
import { SettingsNav } from '@/components/settings/SettingsNav'
import { SettingsOverlay } from '@/components/settings/SettingsOverlay'
import { NavRail, railTab } from '@/components/sidebar/NavRail'
import { BotsPanel } from '@/components/bots/BotsPanel'
import { ChatPanel } from '@/components/sidebar/ChatPanel'
import { Sidebar } from '@/components/sidebar/Sidebar'
import { SidebarAnchor, SidebarLayout } from '@/components/sidebar/SidebarLayout'
import { SidebarWorkspaceSwitcher } from '@/components/sidebar/SidebarWorkspaceSwitcher'
import { TitlebarNavigation } from '@/components/sidebar/TitlebarNavigation'
import { ToastProvider } from '@/components/ui/toast'
import { clientRuntime, isMacDesktop } from '@/lib/clientRuntime'
import { SidePanelNavigation, SidePanelSlot } from '@/lib/sidePanelSlot'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { GlobalVoice } from '@/components/session/FloatingVoice'
import { VoiceDesktopBridge } from '@/lib/voice/VoiceDesktopBridge'
import { AssistantBridge } from '@/lib/assistant/AssistantBridge'
import { modalDialogOpen } from '@/lib/dom/modal'
import { isMobileViewport, useIsMobile } from '@/lib/hooks/useIsMobile'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { TitlebarActionsOutlet, TitlebarProvider, TitlebarSlotOutlet } from '@/lib/titlebar'
import type { BrowserNavigationDirection } from '../../../shared/browserNavigation'

type RootSearch = { settings?: SettingsSection; plugin?: string }
type SettingsSectionNavigation = { replace?: boolean }

export const Route = createRootRoute({
  // Settings rides in the URL so it's a real history entry that ⌘[ / ⌘] and the
  // browser back/forward step in and out of like any other page.
  validateSearch: (search): RootSearch => {
    const settings = isSettingsSection(search.settings) ? search.settings : undefined
    const plugin =
      settings === 'plugins' && typeof search.plugin === 'string' && search.plugin.trim()
        ? search.plugin.trim()
        : undefined
    if (plugin) return { settings, plugin }
    return settings ? { settings } : {}
  },
  component: RootComponent,
})

// Board windows render their route full-bleed: no sidebar, no app titlebar
// (they use the native OS titlebar). windowKind is fixed per window, so the
// branch never changes within a window's lifetime.
function RootComponent() {
  if (clientRuntime.windowKind === 'board' || clientRuntime.windowKind === 'app') {
    return <BoardRoot />
  }
  if (clientRuntime.windowKind === 'launcher') {
    return <LauncherRoot />
  }
  return <VoiceProvider><VoiceDesktopBridge /><RootLayout /></VoiceProvider>
}

function LauncherRoot() {
  return (
    <ToastProvider>
      <main className="h-full overflow-hidden bg-transparent">
        <Outlet />
      </main>
    </ToastProvider>
  )
}

function BoardRoot() {
  const handleBrowserNavigation = useCallback((direction: BrowserNavigationDirection) => {
    if (direction === 'back') window.history.back()
    else window.history.forward()
  }, [])

  useEffect(
    () => clientRuntime.onBrowserNavigation?.(handleBrowserNavigation),
    [handleBrowserNavigation],
  )

  // No extra padding: the board page is h-full, so any would overflow into
  // a permanent sliver of scrollbar.
  return (
    <ToastProvider>
      <main className="h-full overflow-hidden bg-bg">
        <Outlet />
      </main>
    </ToastProvider>
  )
}

const INSTANT = { duration: 0 }
const SIDEBAR_SLIDE = { duration: 0.2, ease: [0.4, 0, 0.2, 1] as const }
const SIDEBAR_DEFAULT_WIDTH = 257
const SIDEBAR_MIN_WIDTH = 200
const SIDEBAR_MAX_WIDTH = 480
const SIDEBAR_PREF_KEY = 'jaz.sidebar'
const SIDEBAR_WIDTH_KEY = 'jaz.sidebarWidth'

const clampSidebarWidth = (w: number) =>
  Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(w)))

function RootLayout() {
  const navigate = useNavigate()
  const router = useRouter()

  // Deep links from board windows ("Open bot in Jaz") land here.
  useEffect(() => {
    return clientRuntime.onOpenRoute?.((path, state) => router.history.push(path, state))
  }, [router])
  // Phones start with the full-screen drawer closed so the thread shows first;
  // the stored preference only governs the desktop column.
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !isMobileViewport() && localStorage.getItem(SIDEBAR_PREF_KEY) !== 'closed',
  )
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY))
    return stored > 0 ? clampSidebarWidth(stored) : SIDEBAR_DEFAULT_WIDTH
  })
  const [resizing, setResizing] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [panelExpanded, setPanelExpanded] = useState(false)
  const [panelRow, setPanelRow] = useState<HTMLDivElement | null>(null)
  const [panelSlot, setPanelSlot] = useState<HTMLDivElement | null>(null)

  // Settings open-state is derived from the URL, not local state. lastSection
  // lets the sidebar button reopen the pane the user last viewed.
  const { settings: settingsSection, plugin: settingsPlugin } = Route.useSearch()
  const settingsOpen = settingsSection !== undefined
  const lastSection = useRef<SettingsSection>('cloud')
  useEffect(() => {
    if (settingsSection) lastSection.current = settingsSection
  }, [settingsSection])

  const openSettings = useCallback(
    (section?: SettingsSection) =>
      void navigate({
        to: '.',
        search: (prev) => ({ ...prev, settings: section ?? lastSection.current, plugin: undefined }),
      }),
    [navigate],
  )
  const goToSettingsSection = useCallback(
    (section: SettingsSection, options?: SettingsSectionNavigation) => {
      if (section === settingsSection) return
      void navigate({
        to: '.',
        search: (prev) => ({ ...prev, settings: section, plugin: section === 'plugins' ? prev.plugin : undefined }),
        replace: options?.replace,
      })
    },
    [navigate, settingsSection],
  )
  const selectSettingsPlugin = useCallback(
    (pluginID: string | null) => {
      void navigate({
        to: '.',
        search: (prev) => ({ ...prev, settings: 'plugins', plugin: pluginID || undefined }),
        replace: true,
      })
    },
    [navigate],
  )
  const closeSettings = useCallback(() => {
    void navigate({ to: '.', search: (prev) => ({ ...prev, settings: undefined, plugin: undefined }) })
  }, [navigate])

  // Phone: the sidebar is a full-screen drawer (CSS `max-sm:w-full`) that slides
  // over the thread rather than a resizable column, and auto-dismisses on
  // navigation to reveal the thread underneath. On desktop the thread panel
  // belongs to Chat and Bots; the other sections take the full card.
  // Only the toggle animates the panel: switching tabs hides and restores it
  // instantly.
  const isMobile = useIsMobile()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const tab = railTab(pathname, settingsOpen)
  const hasPanel = isMobile || tab === 'chat' || tab === '/bots'
  const panelOpen = hasPanel && sidebarOpen
  // Desktop Settings keeps its menu in the column whatever the list toggle says.
  const settingsMenu = settingsOpen && !isMobile
  const columnOpen = settingsMenu || sidebarOpen
  const listVisible = panelOpen || settingsMenu
  useEffect(() => {
    if (isMobile) setSidebarOpen(false)
  }, [isMobile, pathname])

  useEffect(() => {
    // The phone drawer's open/closed state is transient; only persist the
    // desktop column preference so a narrow viewport never clobbers it.
    if (isMobile) return
    localStorage.setItem(SIDEBAR_PREF_KEY, sidebarOpen ? 'open' : 'closed')
  }, [isMobile, sidebarOpen])

  useEffect(() => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth))
  }, [sidebarWidth])

  const handleBrowserNavigation = useCallback(
    (direction: BrowserNavigationDirection) => {
      if (commandOpen) {
        if (direction === 'back') setCommandOpen(false)
        return
      }
      // Settings is a normal history entry now, so it must not trip the modal
      // guard — let back/forward step out of and into it like any page.
      if (!settingsOpen && modalDialogOpen()) return
      if (direction === 'back') window.history.back()
      else window.history.forward()
    },
    [commandOpen, settingsOpen],
  )

  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = sidebarWidth
    setResizing(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(clampSidebarWidth(startWidth + ev.clientX - startX))
    }
    const onUp = () => {
      setResizing(false)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  useEffect(
    () => clientRuntime.onBrowserNavigation?.(handleBrowserNavigation),
    [handleBrowserNavigation],
  )

  // Cmd+S toggles the sidebar where the tab has one — unless something closer
  // (the agent-file editor's save keymap) already claimed the event. Cmd+N starts a thread.
  // Cmd+K toggles the command palette. Cmd+, opens Settings. Cmd+[ / Cmd+]
  // follow browser history.
  useWindowEvent('keydown', (e) => {
    if (e.defaultPrevented) return
    const navigation = browserNavigationDirection(e)
    if (navigation) {
      e.preventDefault()
      handleBrowserNavigation(navigation)
      return
    }
    if (!(e.metaKey || e.ctrlKey)) return
    const key = e.key.toLowerCase()
    if (!e.shiftKey && !e.altKey && key === ',') {
      e.preventDefault()
      setCommandOpen(false)
      setConnectOpen(false)
      openSettings()
      return
    }
    if (!e.shiftKey && key === 's' && hasPanel) {
      e.preventDefault()
      setSidebarOpen((open) => !open)
    }
    if (key === 'n') {
      e.preventDefault()
      navigate({ to: '/new' })
    }
    if (key === 'k' && !e.repeat) {
      // Settings is a rail section, so ⌘K works there unless one of its own
      // dialogs is open on top.
      if (!commandOpen && modalDialogOpen(settingsOpen ? 1 : 0)) return
      e.preventDefault()
      setCommandOpen((open) => !open)
    }
  })

  const reducedMotion = useReducedMotion()
  const slide = resizing || reducedMotion ? INSTANT : SIDEBAR_SLIDE
  // Motion registers layout tracking at mount, even when the first route has no
  // sidebar. Keep it mounted and only project changes to the column toggle.
  const transition = !isMobile && hasPanel ? slide : INSTANT
  const position = useMemo(() => ({
    layout: 'position',
    layoutDependency: columnOpen,
    transition,
  } as const), [columnOpen, transition])
  const main = useRef<HTMLElement>(null)
  // On desktop there's no titlebar strip: the window buttons sit above the
  // thread list and hide while the list is collapsed, so they never jump.
  useEffect(() => {
    clientRuntime.setWindowButtonsVisible?.(listVisible)
  }, [listVisible])

  const navigation = (
    <TitlebarNavigation
      hasPanel={hasPanel}
      panelOpen={panelOpen}
      // Bots start bots from their own panel, not threads.
      newChat={hasPanel && !panelOpen && tab !== '/bots'}
      isMobile={isMobile}
      onToggleSidebar={() => setSidebarOpen((open) => !open)}
      onNavigate={handleBrowserNavigation}
    />
  )
  const canExpand = !isMobile && !settingsOpen
  const expanded = canExpand && panelExpanded
  const sidePanelSlot = useMemo(() => ({
    slot: panelSlot,
    row: panelRow,
    expansion: canExpand ? { expanded, setExpanded: setPanelExpanded } : undefined,
    collapseSidebar: expanded ? undefined : () => setSidebarOpen(false),
  }), [panelSlot, panelRow, expanded, canExpand])
  // Settings covers the page, so the page's own title and actions go too.
  const titleRow = settingsOpen ? (
    <span className="ml-3 text-[13px] font-medium text-ink-2">Settings</span>
  ) : (
    <>
      <div id="titlebar-slot" className="relative z-shell ml-3 flex min-w-0 flex-1 items-center gap-1.5">
        <TitlebarSlotOutlet />
      </div>
      <SidebarAnchor id="titlebar-actions" className="relative z-shell ml-auto flex min-w-0 items-center gap-1.5">
        <TitlebarActionsOutlet />
      </SidebarAnchor>
    </>
  )

  return (
    <TitlebarProvider>
      <ToastProvider>
        <div className="app-chrome flex h-full flex-col">
          {isMobile && (
            <div className="titlebar-drag flex h-[52px] shrink-0 items-center pl-2 pr-3">
              {navigation}
              {titleRow}
            </div>
          )}

          <div className="relative flex min-h-0 flex-1">
            {/* The rail and the thread list sit on the window itself; the
                content floats beside them as cards. */}
            <div className="flex shrink-0 flex-col">
              {!isMobile && (
                <div className="titlebar-drag flex h-[60px] shrink-0 items-center overflow-hidden [contain:inline-size]">
                  <SidebarWorkspaceSwitcher
                    rail={!listVisible}
                    showWithoutCloud
                    className={`min-w-0 ${!listVisible ? 'mx-auto' : isMacDesktop ? 'ml-[84px] mr-3' : 'mx-3'}`}
                  />
                </div>
              )}
              <div className="flex min-h-0 flex-1">
                <NavRail tab={tab} onOpenSidebar={() => setSidebarOpen(true)} onOpenSettings={openSettings} />
                <motion.div
                  className={`shrink-0 max-sm:overflow-hidden max-sm:absolute max-sm:inset-y-0 max-sm:left-0 max-sm:z-drawer max-sm:w-full! ${hasPanel || settingsMenu ? '' : 'hidden'}`}
                  inert={!columnOpen}
                  initial={false}
                  style={{ width: columnOpen ? sidebarWidth : 0 }}
                  animate={{ x: isMobile && !columnOpen ? '-100%' : 0 }}
                  transition={slide}
                >
                  <motion.div
                    className="h-full"
                    initial={false}
                    animate={isMobile || columnOpen ? { opacity: 1, x: 0 } : { opacity: 0, x: -12 }}
                    transition={slide}
                  >
                    <Sidebar
                      width={sidebarWidth}
                      mobile={isMobile}
                      onDismiss={() => setSidebarOpen(false)}
                      resizing={resizing}
                      onResizeStart={startResize}
                      onResizeReset={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
                      onOpenSettings={() => openSettings()}
                    >
                      {settingsMenu ? (
                        <SettingsNav
                          section={settingsSection}
                          onSectionChange={goToSettingsSection}
                          onClose={closeSettings}
                        />
                      ) : (
                        <>
                          {isMobile && <SidebarWorkspaceSwitcher />}
                          {tab === '/bots' ? (
                            <BotsPanel mobile={isMobile} />
                          ) : (
                            <ChatPanel open={panelOpen && tab === 'chat'} mobile={isMobile} onOpenCommandPalette={() => setCommandOpen(true)} />
                          )}
                        </>
                      )}
                    </Sidebar>
                  </motion.div>
                </motion.div>
              </div>
            </div>

            <div ref={setPanelRow} className="relative flex min-w-0 flex-1 sm:mt-2">
              {/* --titlebar-height is the floating title row's height; content
                  starts below it and may scroll beneath it. */}
              <motion.div
                {...position}
                layout
                inert={expanded}
                className="relative flex min-w-0 flex-1 overflow-hidden bg-bg transition-opacity duration-200 ease-out inert:opacity-0 motion-reduce:transition-none sm:mr-2 sm:mb-2 sm:rounded-[13px] sm:shadow-xs sm:[--titlebar-height:46px]"
              >
                <SidebarLayout value={position}>
                  {!isMobile && (
                    <SidebarAnchor
                      // Settings sits below the row, so nothing should show through it there.
                      className={`titlebar-drag absolute inset-x-0 top-0 z-shell flex h-[var(--titlebar-height)] items-center pr-3 pl-3.5 ${settingsOpen ? 'bg-bg' : 'bg-gradient-to-b from-bg from-60% to-transparent'}`}
                    >
                      {!expanded && navigation}
                      {titleRow}
                    </SidebarAnchor>
                  )}
                  <motion.main
                    {...position}
                    ref={main}
                    onLayoutAnimationStart={() => main.current?.toggleAttribute('data-sliding', transition.duration > 0)}
                    onLayoutAnimationComplete={() => main.current?.removeAttribute('data-sliding')}
                    className="min-w-0 flex-1 overflow-y-auto bg-bg pt-[var(--titlebar-height,0px)]"
                  >
                    <SidePanelSlot value={sidePanelSlot}>
                      <SidePanelNavigation value={expanded ? navigation : null}>
                        <Outlet />
                      </SidePanelNavigation>
                    </SidePanelSlot>
                  </motion.main>
                </SidebarLayout>

                <MCPApps />

                <SettingsOverlay
                  open={settingsOpen}
                  section={settingsSection}
                  selectedPlugin={settingsPlugin}
                  onSelectPlugin={selectSettingsPlugin}
                  onSectionChange={goToSettingsSection}
                  onClose={closeSettings}
                />
              </motion.div>
              {/* A thread's side panel floats here as its own card. */}
              <div ref={setPanelSlot} className="contents" />
            </div>
          </div>
        </div>
        <ConnectOverlay open={connectOpen} onClose={() => setConnectOpen(false)} />
        <CommandPalette
          open={commandOpen}
          onOpenChange={setCommandOpen}
          onOpenSettings={openSettings}
          onOpenConnect={() => setConnectOpen(true)}
        />
        <GlobalVoice />
        <AssistantBridge />
      </ToastProvider>
    </TitlebarProvider>
  )
}

function browserNavigationDirection(event: KeyboardEvent): BrowserNavigationDirection | null {
  if (event.key === 'BrowserBack') return 'back'
  if (event.key === 'BrowserForward') return 'forward'
  if (!event.metaKey || event.shiftKey || event.ctrlKey || event.altKey) return null
  if (event.key === '[' || event.code === 'BracketLeft') return 'back'
  if (event.key === ']' || event.code === 'BracketRight') return 'forward'
  return null
}
