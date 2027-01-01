import { useQuery } from '@tanstack/react-query'
import { AppWindow, FileText } from 'lucide-react'
import { useMemo } from 'react'
import { AppThumbnail, ThumbnailSheet } from '@/components/apps/AppThumbnail'
import { threadPanelItems } from '@/components/session/threadPanelItems'
import type { ThreadDetailsView } from '@/components/session/ThreadView'
import { appsQuery } from '@/lib/api/apps'

export function BotArtifacts({ session, events, onAdd, onOpenFile }: ThreadDetailsView) {
  const apps = useQuery(appsQuery({ scope: 'mine', sourceThreadId: session.id }))
  const items = useMemo(() => threadPanelItems({
    session, messages: [], events: events.filter((event) => event.room_message || event.artifact?.presented),
    apps: apps.data,
  }).filter(({ tab }) => tab.kind !== 'canvas'), [session, events, apps.data])
  if (!items.length) {
    if (apps.isError) return <p role="alert" className="text-[13px] text-danger">Couldn’t load artifacts.</p>
    return <p className="p-2 text-[13px] text-ink-3">{apps.isPending ? 'Loading artifacts…' : 'No artifacts yet.'}</p>
  }
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {items.map(({ id, label, tab }) => {
        const app = tab.kind === 'published-app' ? apps.data?.find((item) => item.id === tab.app.id) : undefined
        const document = tab.kind === 'file' || app?.kind === 'document'
        const Icon = document ? FileText : AppWindow
        return (
          <button
            key={id}
            type="button"
            title={label}
            onClick={() => tab.kind === 'file' ? onOpenFile(tab.file) : onAdd(tab)}
            className="group/card min-w-0 cursor-pointer overflow-hidden rounded-[11px] border border-border text-left transition-colors hover:bg-list-hover"
          >
            {app ? <AppThumbnail app={app} /> : (
              <ThumbnailSheet>
                <div className="flex h-full flex-col items-start gap-1.5 p-3 text-ink-2">
                  <Icon size={18} aria-hidden />
                  <span className="line-clamp-2 text-[11px] font-medium wrap-anywhere">{label}</span>
                </div>
              </ThumbnailSheet>
            )}
            <span className="block truncate px-2.5 pt-2 text-[12.5px] font-medium">{label}</span>
            <span className="block px-2.5 pb-2 text-[11.5px] text-ink-3">{document ? 'Document' : 'App'}</span>
          </button>
        )
      })}
    </div>
  )
}
