import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Server, Settings, SquarePen } from 'lucide-react'
import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { modalDialogOpen } from '@/lib/dom/modal'
import { useWindowEvent } from '@/lib/hooks/useWindowEvent'
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue'
import { type SettingsSection, visibleSettingsSections } from '@/components/settings/sections'
import { searchConnections, searchThreads } from '@/lib/api/search'
import { clientRuntime } from '@/lib/clientRuntime'
import { useHasCloud, useIsCloudAdmin, useIsCloudOnly } from '@/lib/cloudSession'
import { keys } from '@/lib/query/keys'
import type { PaletteCommand, PaletteSection, PaletteThread } from './commandPaletteTypes'

type PaletteSearch = (query: string) => PaletteCommand[]

export function usePaletteScope(settingsOpen = false) {
  const [open, show] = useState(false)
  const [search, setSearch] = useState<PaletteSearch>()
  const register = useCallback((provider?: PaletteSearch) => setSearch(() => provider), [])
  useWindowEvent('keydown', (event) => {
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
    if (!open && modalDialogOpen(settingsOpen ? 1 : 0)) return
    event.preventDefault()
    show(!open)
  })
  return useMemo(() => ({ open, show, register, search }), [open, register, search])
}

export const PaletteScope = createContext<ReturnType<typeof usePaletteScope> | null>(null)

function commandMatches(item: PaletteCommand, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return true
  return item.title.toLocaleLowerCase().includes(needle)
}

export function useCommandPaletteItems({
  open,
  query,
  onOpenChange,
  onOpenSettings,
  onOpenConnect,
}: {
  open: boolean
  query: string
  onOpenChange: (open: boolean) => void
  onOpenSettings: (section?: SettingsSection) => void
  onOpenConnect: () => void
}) {
  const localSearch = useContext(PaletteScope)?.search
  const navigate = useNavigate()
  const hasCloud = useHasCloud()
  const cloudOnly = useIsCloudOnly()
  const cloudAdmin = useIsCloudAdmin()
  const debouncedQuery = useDebouncedValue(query.trim(), 140)
  const searchEnabled = open && debouncedQuery.length >= 2

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: 'new-thread',
        kind: 'command',
        title: 'New task',
        icon: SquarePen,
        shortcut: 'N',
        run: () => {
          onOpenChange(false)
          navigate({ to: '/new' })
        },
      },
      {
        id: 'connect-machine',
        kind: 'command',
        title: clientRuntime.capabilities.localBackend ? 'Connect to a machine' : 'Connect to Jaz Cloud',
        icon: Server,
        run: () => {
          onOpenChange(false)
          onOpenConnect()
        },
      },
      {
        id: 'settings',
        kind: 'command',
        title: 'Settings',
        icon: Settings,
        shortcut: ',',
        run: () => {
          onOpenChange(false)
          onOpenSettings()
        },
      },
    ],
    [navigate, onOpenChange, onOpenSettings, onOpenConnect],
  )

  // Each settings section is its own action so the palette can jump straight to
  // Appearance, Memory, etc. They surface only once the user types (matched by
  // section name), keeping the resting palette uncluttered.
  const settingsCommands = useMemo<PaletteCommand[]>(
    () =>
      visibleSettingsSections(hasCloud, !cloudOnly, cloudAdmin).map((sectionItem) => ({
        id: `settings-${sectionItem.id}`,
        kind: 'command',
        title: sectionItem.label,
        icon: sectionItem.icon,
        run: () => {
          onOpenChange(false)
          onOpenSettings(sectionItem.id)
        },
      })),
    [cloudAdmin, cloudOnly, hasCloud, onOpenChange, onOpenSettings],
  )

  // Archived chats stay searchable and get their own section after the active
  // ones. The key must carry the same flag so it never collides with a
  // non-archived search.
  const threadSearch = useQuery({
    queryKey: keys.threadSearch(debouncedQuery, true),
    queryFn: ({ signal }) =>
      searchThreads({
        query: debouncedQuery,
        includeArchived: true,
        limit: 16,
        signal,
      }),
    enabled: searchEnabled,
    staleTime: 15_000,
  })

  // Connected servers' search tools answer in sections of their own.
  const connectionSearch = useQuery({
    queryKey: keys.connectionSearch(debouncedQuery),
    queryFn: ({ signal }) => searchConnections(debouncedQuery, signal),
    enabled: searchEnabled,
    staleTime: 15_000,
  })

  // Rendering consumes the commands and the result sections directly; the
  // flat `items` in the same order is the index space for keyboard navigation.
  const { commandItems, sections, items } = useMemo(() => {
    const baseItems = commands.filter((item) => commandMatches(item, query))
    const sectionItems = query.trim()
      ? settingsCommands.filter((item) => commandMatches(item, query))
      : []
    const local = open && localSearch ? localSearch(query).map((item) => ({
      ...item, run: () => {
        onOpenChange(false)
        item.run()
      },
    })) : []
    const commandItems = [...local, ...baseItems, ...sectionItems]
    const threads: PaletteThread[] =
      searchEnabled && threadSearch.data
        ? threadSearch.data.map((result) => ({
            id: `thread-${result.thread_id}-${result.message_seq ?? 0}`,
            kind: 'thread',
            result,
          }))
        : []
    const connections: PaletteSection[] =
      searchEnabled && connectionSearch.data
        ? connectionSearch.data.map((section) => ({
            id: `connection-${section.server_id}`,
            label: section.name,
            app: { title: section.name, icon: section.icon },
            items: section.results.map((result) => ({
              id: `connection-${section.server_id}-${result.id}`,
              kind: 'connection',
              serverId: section.server_id,
              result,
            })),
          }))
        : []
    const sections: PaletteSection[] = [
      { id: 'threads', label: 'Threads', items: threads.filter((item) => !item.result.archived) },
      ...connections,
      { id: 'archived', label: 'Archived', items: threads.filter((item) => item.result.archived) },
    ].filter((section) => section.items.length > 0)
    return {
      commandItems,
      sections,
      items: [...commandItems, ...sections.flatMap((section) => section.items)],
    }
  }, [open, localSearch, onOpenChange, commands, settingsCommands, query, searchEnabled, threadSearch.data, connectionSearch.data])

  return {
    debouncedQuery,
    items,
    commandItems,
    sections,
    searchEnabled,
    searching: threadSearch.isFetching || connectionSearch.isFetching,
  }
}
