import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronLeft } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppThumbnail } from '@/components/apps/AppThumbnail'
import { ArtifactBlock } from '@/components/session/ArtifactBlock'
import type { ThreadDetailsView } from '@/components/session/ThreadView'
import { botArtifactsQuery } from '@/lib/api/bots'
import type { BotArtifact } from '@/lib/api/canonicalThreadTypes'
import { publishedAppTab } from '@/lib/sidePanelTabs'

export function BotArtifacts({ session, onAdd }: ThreadDetailsView) {
  const { data, isPending, isError, isFetching, hasNextPage, fetchNextPage } = useInfiniteQuery(botArtifactsQuery(session.id))
  const [opened, setOpened] = useState<BotArtifact>()
  const end = useRef<HTMLButtonElement>(null)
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
    if (!target || isFetching || isError || !hasNextPage || opened) return
    const observer = new IntersectionObserver(([entry]) => {
      const panel = target.closest('[role=tabpanel]')
      if (entry.isIntersecting && panel?.scrollTop) void fetchNextPage({ cancelRefetch: false })
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [fetchNextPage, hasNextPage, isError, isFetching, opened])

  if (opened) return (
    <>
      <button type="button" className="mb-3 flex cursor-pointer items-center gap-1 text-sm" onClick={() => setOpened(undefined)}>
        <ChevronLeft size={14} aria-hidden />Back
      </button>
      <ArtifactBlock artifact={opened.widget} />
    </>
  )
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
          onClick={() => item.widget ? setOpened(item) : onAdd(publishedAppTab(item))}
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
    </div>
  )
}
