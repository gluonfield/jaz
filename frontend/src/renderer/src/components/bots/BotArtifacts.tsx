import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { PanelRightOpen, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppRenderer } from '@/components/apps/AppRenderer'
import { AppThumbnail } from '@/components/apps/AppThumbnail'
import { ArtifactFrame } from '@/components/artifacts/ArtifactFrame'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { IconButton } from '@/components/ui/IconButton'
import { appDetailQuery } from '@/lib/api/apps'
import { botArtifactsQuery } from '@/lib/api/bots'
import type { BotArtifact } from '@/lib/api/canonicalThreadTypes'
import { artifactInputFromEvent } from '@/lib/artifacts'
import { publishedAppTab, type DetailTab } from '@/lib/sidePanelTabs'

export function BotArtifacts({ botId, onAdd }: { botId: string; onAdd: (tab: DetailTab) => void }) {
  const { data, isPending, isError, isFetching, hasNextPage, fetchNextPage } = useInfiniteQuery(botArtifactsQuery(botId))
  const end = useRef<HTMLButtonElement>(null)
  const [preview, setPreview] = useState<BotArtifact>()
  const close = () => setPreview(undefined)
  const items = useMemo(() => {
    const records = new Map<string, BotArtifact>()
    for (const page of data?.pages ?? []) {
      for (const item of page.items) {
        const key = item.source_key || item.id
        const previous = records.get(key)
        if (!previous || (previous.widget && !item.widget)) records.set(key, item)
      }
    }
    return [...records.values()]
  }, [data])
  useEffect(() => {
    const target = end.current
    if (!target || isFetching || isError || !hasNextPage) return
    const observer = new IntersectionObserver(([entry]) => {
      const panel = target.closest('[role=tabpanel]')
      if (entry.isIntersecting && panel?.scrollTop) void fetchNextPage({ cancelRefetch: false })
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [fetchNextPage, hasNextPage, isError, isFetching])

  if (!items.length) {
    if (isError) return <p role="alert" className="text-[13px] text-danger">Couldn’t load artifacts.</p>
    return <p className="p-2 text-[13px] text-ink-3">{isPending ? 'Loading artifacts…' : 'No artifacts yet.'}</p>
  }
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          title={item.title}
          onClick={() => setPreview(item)}
          className="bot-artifact group/card min-w-0 cursor-pointer overflow-hidden rounded-xl text-left transition-colors hover:bg-list-hover"
        >
          <AppThumbnail app={{ ...item, kind: 'artifact' }} html={item.widget?.widget_code} />
          <span className="block truncate px-2.5 pt-1 text-[12.5px] font-medium">{item.title}</span>
          <span className="block px-2.5 pb-2 text-[11.5px] text-ink-3">{item.widget ? 'Widget' : 'App'}</span>
        </button>
      ))}
      {hasNextPage && (
        <button ref={end} type="button" disabled={isFetching} onClick={() => void fetchNextPage()}
          className="col-span-2 cursor-pointer py-2 text-xs text-ink-2">
          {isError ? 'Try again' : isFetching ? 'Loading…' : 'Load older artifacts'}
        </button>
      )}
      <Dialog open={!!preview} title={preview?.title ?? ''} onClose={close}
        className="flex h-[85dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-bg text-ink shadow-2xl">
        {preview && <QuickLook item={preview} close={close} onAdd={onAdd} />}
      </Dialog>
    </div>
  )
}

function QuickLook({ item, close, onAdd }: { item: BotArtifact; close: () => void; onAdd: (tab: DetailTab) => void }) {
  const body = useRef<HTMLDivElement>(null)
  const widget = artifactInputFromEvent(item.widget)
  useEffect(() => {
    const escape = (event: MessageEvent) => {
      if (event.data?.type !== 'jaz:artifact-escape') return
      const frame = document.activeElement
      if (frame instanceof HTMLIFrameElement && body.current?.contains(frame) && event.source === frame.contentWindow) close()
    }
    window.addEventListener('message', escape)
    return () => window.removeEventListener('message', escape)
  }, [close])

  function pin() {
    close()
    onAdd(item.widget ? { id: item.id, kind: 'widget', widget: item.widget } : publishedAppTab(item))
  }

  return (
    <>
      <div className="flex items-center gap-2 py-2 pr-2 pl-5">
        <h2 className="flex-1 truncate text-sm font-medium">{item.title}</h2>
        <Button size="sm" onClick={pin}><PanelRightOpen size={14} aria-hidden /> Open in SidePanel</Button>
        <IconButton aria-label="Close preview" onClick={close}><X size={16} /></IconButton>
      </div>
      <div ref={body} className="min-h-0 flex-1 overflow-auto overscroll-contain">
        {widget ? (
          <div className="mx-auto max-w-widget p-4"><ArtifactFrame input={widget} data={item.widget?.data} /></div>
        ) : <AppPreview id={item.id} />}
      </div>
    </>
  )
}

function AppPreview({ id }: { id: string }) {
  const detail = useQuery(appDetailQuery(id))
  if (detail.isPending) return <EmptyState title="Loading artifact…" />
  if (detail.isError || !detail.data) return <EmptyState title="Artifact unavailable" />
  return <AppRenderer app={detail.data} />
}
