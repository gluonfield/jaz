import { buildPresentation, parseZip, RECOMMENDED_ZIP_LIMITS, type PresentationData } from '@gluonfield/pptx-renderer/source'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Minus, PanelLeft, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { PptxSlide, SlideCanvas } from '@/components/session/PptxSlide'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { sessionFileUpdate } from '@/lib/api/sessions'
import { useRefetchAfterWork } from '@/lib/hooks/useRefetchAfterWork'
import { keys } from '@/lib/query/keys'
import type { SendMessageHandler } from '@/lib/sendMessage'

const zipLimits = {
  ...RECOMMENDED_ZIP_LIMITS,
  maxEntryUncompressedBytes: 64 * 1024 * 1024,
  maxConcurrency: 4,
}

type Deck = { model: PresentationData; version: string }

export default function PptxFileView({ sessionId, cloudRunId, path, working, visible, page = 1, onSend }: {
  sessionId: string
  cloudRunId?: string
  path: string
  working: boolean
  visible: boolean
  page?: number
  onSend?: SendMessageHandler
}) {
  const { data: deck, error, refetch } = useQuery<Deck>({
    queryKey: [...keys.sessionFile(sessionId, path), 'presentation', cloudRunId],
    queryFn: async ({ client, queryKey, signal }) => {
      const previous = client.getQueryData<Deck>(queryKey)
      const update = await sessionFileUpdate(sessionId, path, signal, cloudRunId, previous?.version)
      if (!update) return previous!
      const { bytes, version } = update
      signal.throwIfAborted()
      if (bytes.byteLength > zipLimits.maxTotalUncompressedBytes) throw new Error('The presentation is too large to preview.')
      const files = await parseZip(bytes, zipLimits)
      signal.throwIfAborted()
      const model = buildPresentation(files, { lazySlides: true })
      if (!model.slides.length || !(model.width > 0 && model.height > 0)) throw new Error('No slides to display.')
      return { model, version }
    },
    enabled: visible,
    refetchInterval: working ? 2000 : 10_000,
    retry: false,
    gcTime: 0,
    structuralSharing: false,
  })
  useRefetchAfterWork(working, refetch)
  const [index, setIndex] = useState(page - 1)
  const [zoom, setZoom] = useState(100)
  const [thumbnails, setThumbnails] = useState(true)
  const rail = useRef<HTMLElement>(null)

  useEffect(() => setIndex(page - 1), [page])
  const count = deck?.model.slides.length ?? 0
  const current = Math.min(index, count - 1)
  if (count && current !== index) setIndex(current)
  useEffect(() => {
    if (visible) rail.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, visible, thumbnails])

  return <div className="flex h-full min-h-0 flex-col text-ink">
    {error ? <div className="flex items-center gap-2 px-3 py-2">
      <p role="alert" className="min-w-0 flex-1 text-xs wrap-anywhere text-danger">
        {deck ? 'Showing the previous version. ' : 'Couldn’t open this presentation. '}{error.message}
      </p>
      <Button size="sm" onClick={() => void refetch()}>Retry</Button>
    </div> : null}
    {deck ? <div tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={event => {
      if (event.target instanceof HTMLInputElement || event.altKey || event.ctrlKey || event.metaKey) return
      const pageKeys: Record<string, number> = {
        ArrowRight: current + 1, ArrowDown: current + 1, PageDown: current + 1,
        ArrowLeft: current - 1, ArrowUp: current - 1, PageUp: current - 1,
        Home: 0, End: count - 1,
      }
      const next = pageKeys[event.key]
      if (next === undefined) return
      const position = Math.max(0, Math.min(count - 1, next))
      const thumbnail = rail.current?.children[position]
      if (thumbnail instanceof HTMLElement) thumbnail.focus({ preventScroll: true })
      else event.currentTarget.focus({ preventScroll: true })
      setIndex(position)
      event.preventDefault()
    }}>
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b border-border px-2 text-xs tabular-nums">
        <IconButton size="sm" aria-label="Show thumbnails" aria-pressed={thumbnails} onClick={() => setThumbnails(!thumbnails)}><PanelLeft size={15} /></IconButton>
        <div className="flex items-center gap-1">
          <IconButton size="sm" aria-label="Previous slide" disabled={!current} onClick={() => setIndex(current - 1)}><ChevronLeft size={16} /></IconButton>
          <span aria-live="polite" className="whitespace-nowrap">{current + 1} <span className="text-ink-3">/ {count}</span></span>
          <IconButton size="sm" aria-label="Next slide" disabled={current === count - 1} onClick={() => setIndex(current + 1)}><ChevronRight size={16} /></IconButton>
        </div>
        <div className="flex items-center">
          <IconButton size="sm" aria-label="Zoom out" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}><Minus size={14} /></IconButton>
          <Button size="sm" aria-label="Fit slide" className="min-w-12" onClick={() => setZoom(100)}>{zoom === 100 ? 'Fit' : zoom + '%'}</Button>
          <IconButton size="sm" aria-label="Zoom in" disabled={zoom >= 400} onClick={() => setZoom(zoom + 25)}><Plus size={14} /></IconButton>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        {thumbnails ? <nav ref={rail} aria-label="Slides" className="scrollbar-quiet flex w-[19%] min-w-20 max-w-40 shrink-0 flex-col gap-3 overflow-y-auto border-r border-border bg-surface p-2">
          {deck.model.slides.map((slide, position) => <button key={slide.index} type="button" aria-label={`Slide ${slide.index + 1}`} aria-current={current === position ? 'page' : undefined}
            className="group block w-full shrink-0 cursor-pointer rounded-sm text-left text-[11px] text-ink-3 tabular-nums aria-[current=page]:text-blue-500"
            onClick={() => setIndex(position)}>
            <div className="mb-1 overflow-hidden rounded-sm shadow-sm ring-1 ring-border group-hover:ring-ink-3 group-aria-[current=page]:ring-2 group-aria-[current=page]:ring-blue-500" style={{ aspectRatio: deck.model.width / deck.model.height }}>
              <SlideCanvas model={deck.model} slide={slide} thumbnail />
            </div>
            {slide.index + 1}
          </button>)}
        </nav> : null}
        <PptxSlide key={`${deck.version}:${current}`} model={deck.model} slide={deck.model.slides[current]} path={path} zoom={zoom} onSend={error ? undefined : onSend} />
      </div>
    </div> : !error ? <p role="status" className="p-3 text-xs text-ink-3">Loading presentation…</p> : null}
  </div>
}
