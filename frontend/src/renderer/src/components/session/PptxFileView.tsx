import { buildPresentation, parseZip, RECOMMENDED_ZIP_LIMITS, type PresentationData } from '@gluonfield/pptx-renderer/source'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Minus, PanelLeft, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { PptxSlide, SlideThumbnail } from '@/components/session/PptxSlide'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { sessionFileUpdate } from '@/lib/api/sessions'
import { useRefetchAfterWork } from '@/lib/hooks/useRefetchAfterWork'
import { keys } from '@/lib/query/keys'
import type { SendMessageHandler } from '@/lib/sendMessage'
import type { FileLocation } from '@shared/fileReader'

const zipLimits = {
  ...RECOMMENDED_ZIP_LIMITS,
  maxEntryUncompressedBytes: 64 * 1024 * 1024,
  maxConcurrency: 4,
}

type Deck = { model: PresentationData; version: string }

type ViewerProps = {
  path: string
  visible: boolean
  location?: FileLocation
  onSend?: SendMessageHandler
}

export default function PptxFileView({ sessionId, cloudRunId, working, ...viewer }: ViewerProps & {
  sessionId: string
  cloudRunId?: string
  working: boolean
}) {
  const { path, visible } = viewer
  const { data: deck, error, refetch } = useQuery<Deck>({
    queryKey: [...keys.sessionFile(sessionId, path), 'presentation', cloudRunId],
    queryFn: async ({ client, queryKey, signal }) => {
      const previous = client.getQueryData<Deck>(queryKey)
      const update = await sessionFileUpdate(sessionId, path, {
        signal,
        cloudRunId,
        version: previous?.version,
        maxBytes: zipLimits.maxTotalUncompressedBytes,
      })
      if (!update) return previous!
      const { bytes, version } = update
      signal.throwIfAborted()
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
  useRefetchAfterWork(working, () => {
    if (visible) void refetch()
  })

  return <div className="flex h-full min-h-0 flex-col text-ink">
    {error ? <div className="flex items-center gap-2 px-3 py-2">
      <p role="alert" className="min-w-0 flex-1 text-xs wrap-anywhere text-danger">
        {deck ? 'Showing the previous version. ' : 'Couldn’t open this presentation. '}{error.message}
      </p>
      <Button size="sm" onClick={() => void refetch()}>Retry</Button>
    </div> : null}
    {deck ? <SlideViewer {...viewer} {...deck} onSend={error ? undefined : viewer.onSend} /> : null}
    {!deck && !error ? <p role="status" className="p-3 text-xs text-ink-3">Loading presentation…</p> : null}
  </div>
}

function SlideViewer({ model, version, path, visible, location, onSend }: ViewerProps & Deck) {
  const [index, setIndex] = useState((location?.page ?? 1) - 1)
  const [zoom, setZoom] = useState(100)
  const [thumbnails, setThumbnails] = useState(true)
  const rail = useRef<HTMLElement>(null)

  useEffect(() => {
    if (location?.page) setIndex(location.page - 1)
  }, [location])
  const count = model.slides.length
  const current = Math.min(index, count - 1)
  if (current !== index) setIndex(current)
  useEffect(() => {
    if (visible) rail.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, visible, thumbnails])

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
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
  }

  return <div tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={navigate}>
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
        {model.slides.map((slide, position) => <button key={slide.index} type="button" aria-label={`Slide ${slide.index + 1}`} aria-current={current === position ? 'page' : undefined}
          className="group block w-full shrink-0 cursor-pointer rounded-sm text-left text-[11px] text-ink-3 tabular-nums aria-[current=page]:text-blue-500"
          onClick={() => setIndex(position)}>
          <SlideThumbnail model={model} slide={slide} />
          {slide.index + 1}
        </button>)}
      </nav> : null}
      <PptxSlide key={`${version}:${current}`} model={model} slide={model.slides[current]} path={path} zoom={zoom} onSend={onSend} />
    </div>
  </div>
}
