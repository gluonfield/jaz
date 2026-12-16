import { useQuery } from '@tanstack/react-query'
import { Link, linkOptions, useRouterState } from '@tanstack/react-router'
import { LayoutGrid, MessageSquare, PanelsTopLeft, Settings } from 'lucide-react'
import { useRef, useState } from 'react'
import { AppIcon } from '@/components/apps/AppIcon'
import { tabClass, tabTip } from '@/components/sidebar/tabStyle'
import { IconImage } from '@/components/ui/IconImage'
import { UpdateIndicator } from '@/components/update/UpdateIndicator'
import { WhatsNew } from '@/components/update/WhatsNew'
import { BotsGlyph } from '@/components/bots/BotAvatar'
import type { SettingsSection } from '@/components/settings/sections'
import { botsQuery } from '@/lib/api/bots'
import { entrypointKey, mcpEntrypointsQuery } from '@/lib/api/mcp'
import { pluginsQuery } from '@/lib/api/plugins'
import { useCloudSession } from '@/lib/cloudSession'
import { modalDialogOpen } from '@/lib/dom/modal'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'

// The sections beside Chat. Bots keeps the thread panel for its own list;
// the rest take the whole content card.
export const SECTIONS = [
  { to: '/bots', label: 'Bots', Icon: BotsGlyph },
  { to: '/apps', label: 'Artifacts', Icon: LayoutGrid },
] as const

// The rail holds two groups on the same ground: Chats with Bots, then Apps
// leading the apps that connected servers and plugins add.
const GROUP_CLASS = 'flex flex-col gap-[5px] rounded-[13px] bg-bg/50 p-1 dark:bg-bg/30'
const APPS_AT = SECTIONS.findIndex(({ to }) => to === '/apps')

export type RailTab = 'chat' | 'settings' | (typeof SECTIONS)[number]['to'] | `/apps/${string}/${string}` | `/plugins/${string}`

// Settings rides in the URL search over any page, so it outranks the path.
export function railTab(pathname: string, settingsOpen: boolean): RailTab {
  if (settingsOpen) return 'settings'
  const mcpApp = /^\/apps\/([^/]+\/[^/]+)/.exec(pathname)?.[1]
  if (mcpApp) return `/apps/${mcpApp}` as RailTab
  const plugin = /^\/plugins\/([^/]+)$/.exec(pathname)?.[1]
  if (plugin) return `/plugins/${plugin}`
  // Loops open from the Bots panel, so they keep it.
  const section = pathname.startsWith('/loops') ? '/bots' : pathname
  return SECTIONS.find(({ to }) => section === to || section.startsWith(`${to}/`))?.to ?? 'chat'
}

// Everything beside Chat takes the whole content card: the built-in sections,
// then each sidebar app a connected MCP server declares.
export function useRailSections() {
  const apps = (useQuery(mcpEntrypointsQuery).data ?? []).filter((entry) => entry.type === 'global')
  const plugins = useQuery(pluginsQuery).data ?? []
  return [
    ...SECTIONS.map(({ to, label, Icon }) => ({ path: to, label, icon: <Icon aria-hidden />, link: linkOptions({ to }) })),
    ...apps.map((app) => ({
      path: `/apps/${entrypointKey(app)}`,
      label: app.title,
      icon: <AppIcon app={app} />,
      link: linkOptions({ to: '/apps/$serverId/$tool', params: { serverId: app.server_id, tool: app.tool } }),
    })),
    ...plugins.flatMap((plugin) => plugin.installed && plugin.enabled && plugin.page ? [{
      path: `/plugins/${plugin.name}`,
      label: plugin.display_name,
      icon: plugin.icon_data_url ? <IconImage src={plugin.icon_data_url} className="size-[18px]" /> : <PanelsTopLeft aria-hidden />,
      link: linkOptions({ to: '/plugins/$plugin', params: { plugin: plugin.name } }),
    }] : []),
  ]
}

export function NavRail({
  tab,
  onOpenSidebar,
  onOpenSettings,
}: {
  tab: RailTab
  onOpenSidebar: () => void
  onOpenSettings: (section?: SettingsSection) => void
}) {
  const rail = useRef<HTMLElement>(null)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { activeWorkspaceId } = useCloudSession()
  const sections = useRailSections()
  const botsUnread = useQuery({
    ...botsQuery,
    select: (bots) => bots.some((bot) => bot.unread),
  }).data

  // The Chat tab returns to the thread the user left, the way switching apps
  // does; a fresh /new or workspace switch clears it so the tab lands back on
  // the composer instead of a previous workspace's thread.
  const [lastSession, setLastSession] = useState<{ workspaceId: string; id?: string }>({
    workspaceId: activeWorkspaceId,
  })
  const session = /^\/sessions\/([^/]+)/.exec(pathname)?.[1]
  const activeLastSession = lastSession.workspaceId === activeWorkspaceId ? lastSession.id : undefined
  const current = session ?? (pathname === '/new' ? undefined : activeLastSession)
  if (lastSession.workspaceId !== activeWorkspaceId || current !== lastSession.id) {
    setLastSession({ workspaceId: activeWorkspaceId, id: current })
  }

  useWindowEvent('keydown', (event) => {
    if (!event.metaKey || event.defaultPrevented || event.altKey || event.ctrlKey || event.shiftKey || event.repeat) return
    if (!/^[1-9]$/.test(event.key) || modalDialogOpen(tab === 'settings' ? 1 : 0)) return
    const target = rail.current?.querySelectorAll<HTMLElement>('[data-rail-tab]')[Number(event.key) - 1]
    if (!target) return
    event.preventDefault()
    target.focus({ preventScroll: true })
    target.click()
  }, tab !== 'chat')

  const tabs = sections.map((section, index) => (
    <Link
      key={section.path}
      {...section.link}
      data-rail-tab=""
      aria-label={section.path === '/bots' && botsUnread ? 'Bots (unread messages)' : section.label}
      onClick={section.path === '/bots' ? onOpenSidebar : undefined}
      className={tabClass(tab === section.path)}
      {...tabTip(section.label, tab !== 'chat' ? index + 2 : undefined)}
    >
      {section.icon}
      {section.path === '/bots' && botsUnread && (
        <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />
      )}
    </Link>
  ))

  return (
    <nav ref={rail} aria-label="Sections" className="scrollbar-quiet flex w-[60px] shrink-0 flex-col items-center gap-2 overflow-y-auto pb-2 max-sm:hidden">
      <div className={GROUP_CLASS}>
        <Link
          to={current ? '/sessions/$sessionId' : '/new'}
          params={current ? { sessionId: current } : {}}
          data-rail-tab=""
          aria-label="Chats"
          onClick={onOpenSidebar}
          className={tabClass(tab === 'chat')}
          {...tabTip('Chats', tab !== 'chat' ? 1 : undefined)}
        >
          <MessageSquare aria-hidden />
        </Link>
        {tabs.slice(0, APPS_AT)}
      </div>
      <div className={GROUP_CLASS}>{tabs.slice(APPS_AT)}</div>
      <div className="mt-auto flex flex-col gap-2">
        <WhatsNew onOpenSettings={onOpenSettings} />
        <UpdateIndicator />
        <button
          type="button"
          data-rail-tab=""
          onClick={() => onOpenSettings()}
          aria-label="Settings"
          className={tabClass(tab === 'settings')}
          {...tabTip('Settings', tab !== 'chat' ? sections.length + 2 : undefined)}
        >
          <Settings aria-hidden />
        </button>
      </div>
    </nav>
  )
}
