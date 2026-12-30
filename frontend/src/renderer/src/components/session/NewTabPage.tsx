import { useQuery } from '@tanstack/react-query'
import { CornerDownLeft, FileText, Globe, Search } from 'lucide-react'
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AppIcon } from '@/components/apps/AppIcon'
import { KindIcon, TAB_TYPES } from '@/components/session/SidePanelTabs'
import { threadPanelItems } from '@/components/session/threadPanelItems'
import { GoogleMark } from '@/components/ui/GoogleMark'
import { IconSwap } from '@/components/ui/IconSwap'
import { SearchField } from '@/components/ui/SearchField'
import { appsQuery } from '@/lib/api/apps'
import { sessionCanvasQuery } from '@/lib/api/canvas'
import { entrypointKey, mcpEntrypointsQuery } from '@/lib/api/mcp'
import type { ChatMessage, Session, SessionEvent } from '@/lib/api/types'
import { useRefetchAfterWork } from '@/lib/hooks/useRefetchAfterWork'
import { publishedAppTab, type NewSidePanelTab } from '@/lib/sidePanelTabs'
import type { FileReference } from '@shared/fileReader'
import { resolveAddress } from '@shared/preview'

const TOOLS = ['file', 'preview', 'terminal', 'diff'] as const
const RECENT = 6

// What Enter opens for the text in the field.
const ADDRESS_ICONS = { blank: Search, search: GoogleMark, website: Globe, file: FileText }

type Choice = { id: string; label: string; icon: ReactNode; open: () => void }

// What an empty side panel and a New tab show: a field that opens an address or
// searches Google, the panel's tools, plugin views, and recent files and artifacts.
export function NewTabPage({ session, messages, events, readCanvas, working, onAdd, onOpenFile, onOpenURL }: {
  session: Pick<Session, 'id' | 'runtime_ref'>
  messages: ChatMessage[]
  events: SessionEvent[]
  readCanvas: boolean
  working: boolean
  onAdd: (tab: NewSidePanelTab) => void
  onOpenFile: (file: FileReference) => void
  onOpenURL: (url: string) => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useId()
  const { data: threadApps } = useQuery(appsQuery({ scope: 'mine', sourceThreadId: session.id }))
  const { data: canvas, refetch } = useQuery({ ...sessionCanvasQuery(session.id), enabled: readCanvas })
  useRefetchAfterWork(working && readCanvas, refetch)
  const { data: entrypoints } = useQuery(mcpEntrypointsQuery)
  const { data: apps } = useQuery(appsQuery({ scope: 'all' }))
  const items = useMemo(() => threadPanelItems({ session, messages, events, apps: threadApps, canvas }), [session, messages, events, threadApps, canvas])
  const recent = useMemo(() => {
    const choices = new Map<string, Choice>()
    const library = (apps ?? []).filter((app) => app.in_library !== false && app.status !== 'deleting')
    const accessible = new Set([...(threadApps ?? []), ...library].map((app) => app.id))
    for (const { id, label, tab } of items) {
      if (tab.kind === 'published-app' && !accessible.has(tab.app.id)) continue
      choices.set(id, { id, label, icon: <KindIcon kind={tab.kind} path={tab.kind === 'file' ? tab.file.path : undefined} />, open: () => tab.kind === 'file' ? onOpenFile(tab.file) : onAdd(tab) })
    }
    for (const app of library.toSorted((a, b) => b.updated_at.localeCompare(a.updated_at))) {
      const tab = publishedAppTab(app)
      if (!choices.has(tab.id)) choices.set(tab.id, { id: tab.id, label: app.title, icon: <KindIcon kind="published-app" />, open: () => onAdd(tab) })
    }
    return [...choices.values()]
  }, [items, apps, threadApps, onAdd, onOpenFile])

  const address = resolveAddress(query)
  const opens = address?.kind ?? 'blank'
  const AddressIcon = ADDRESS_ICONS[opens]
  const needle = query.trim().toLowerCase()
  const shown = (choices: Choice[], limit = choices.length) => needle ? choices.filter((choice) => choice.label.toLowerCase().includes(needle)) : choices.slice(0, limit)
  const groups = [
    { label: 'Open', tiles: true, choices: shown(TOOLS.map((kind) => {
      const { label, icon: Icon } = TAB_TYPES[kind]
      return { id: kind, label, icon: <Icon size={16} />, open: () => onAdd(kind) }
    })) },
    { label: 'Plugins', choices: shown((entrypoints ?? []).filter((entry) => entry.type === 'thread').map((entry) => ({ id: entrypointKey(entry), label: entry.title, icon: <AppIcon app={entry} size={14} />, open: () => onAdd(entry) }))) },
    { label: 'Recent', choices: shown(recent, RECENT) },
  ].filter((group) => group.choices.length)
  // What the arrow keys step through, from the field itself.
  const stops = [null, ...groups.flatMap((group) => group.choices)]
  const current = stops[active]

  const search = (value: string) => {
    setQuery(value)
    setActive(0)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step) {
      event.preventDefault()
      setActive((index) => (index + step + stops.length) % stops.length)
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (current) current.open()
      else if (address) onOpenURL(address.url)
    } else if (event.key === 'Escape' && query) {
      event.preventDefault()
      search('')
    }
  }
  const option = (choice: Choice, className: string, children: ReactNode) => (
    <button key={choice.id} id={`${list}-${stops.indexOf(choice)}`} type="button" role="option" tabIndex={-1} aria-selected={choice === current} onClick={choice.open} className={`cursor-pointer text-left text-[13px] transition-colors duration-150 ${className}`}>
      {children}
    </button>
  )
  const row = (choice: Choice) => option(choice, 'group flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-ink-2 hover:bg-list-hover hover:text-ink aria-selected:bg-list-active aria-selected:text-ink', <>
    <span className="grid size-3.5 shrink-0 place-items-center text-ink-3">{choice.icon}</span>
    <span className="min-w-0 flex-1 truncate">{choice.label}</span>
    <CornerDownLeft size={13} className="hidden shrink-0 text-ink-3 group-aria-selected:block" aria-hidden />
  </>)
  const tile = (choice: Choice) => option(choice, 'flex h-[76px] min-w-0 flex-col items-start justify-between rounded-xl bg-list-hover p-3 text-ink hover:bg-list-active aria-selected:bg-list-active', <>
    <span className="text-ink-2">{choice.icon}</span>
    <span className="max-w-full truncate">{choice.label}</span>
  </>)

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-[18vh]">
      <div className="mx-auto w-full max-w-[480px]">
        <SearchField
          value={query}
          onChange={search}
          placeholder="Search or enter a URL"
          icon={<IconSwap id={opens}><AddressIcon size={14} /></IconSwap>}
          className="h-10"
          role="combobox"
          aria-expanded={groups.length > 0}
          aria-autocomplete="list"
          aria-controls={list}
          aria-activedescendant={current ? `${list}-${active}` : undefined}
          onKeyDown={onKeyDown}
        />
        <div id={list} role="listbox" aria-label="New tab">
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <div aria-hidden className="mb-2 mt-6 px-0.5 text-[12px] text-ink-3">{group.label}</div>
              {group.tiles ? <div className="grid grid-cols-4 gap-2">{group.choices.map(tile)}</div> : group.choices.map(row)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
