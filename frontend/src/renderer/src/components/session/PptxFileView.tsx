import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Download, PanelLeft, Play, SquareDashedMousePointer } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useFileDownload } from '@/components/session/FileActions'
import { readDeck, steppedSlide, zipLimits, type Deck } from '@/components/session/pptxDeck'
import { PptxSlide, SlideShow, SlideThumbnail, type Zoom } from '@/components/session/PptxSlide'
import { ActionRow, focusFirstRow } from '@/components/ui/ActionMenu'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { MenuRow, Popover } from '@/components/ui/Popover'
import { sessionFileUpdate } from '@/lib/api/sessions'
import { useRefetchAfterWork } from '@/lib/hooks/useRefetchAfterWork'
import { keys } from '@/lib/query/keys'
import type { SendMessageHandler } from '@/lib/sendMessage'
import type { FileLocation } from '@shared/fileReader'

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
  const download = useFileDownload(sessionId, path, cloudRunId)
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
      return { ...await readDeck(update.bytes, signal), version: update.version }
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
    {deck ? <SlideViewer {...viewer} {...deck} download={download} onSend={error ? undefined : viewer.onSend} /> : null}
    {!deck && !error ? <p role="status" className="p-3 text-xs text-ink-3">Loading presentation…</p> : null}
  </div>
}

const pill = 'flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[13px] whitespace-nowrap text-ink-2 transition-[background-color,color,scale] duration-150 hover:bg-surface-2 hover:text-ink active:scale-[0.97] aria-expanded:bg-surface-2 aria-expanded:text-ink'
const zooms = [50, 75, 100, 125, 150, 200]

function SlideViewer({ model, notes, version, path, visible, location, onSend, download }: ViewerProps & Deck & { download: () => void }) {
  const [index, setIndex] = useState((location?.page ?? 1) - 1)
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [rail, setRail] = useState(true)
  const [asking, setAsking] = useState(true)
  const [notesOpen, setNotesOpen] = useState(false)
  const [presenting, setPresenting] = useState(false)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (location?.page) setIndex(location.page - 1)
  }, [location])
  const count = model.slides.length
  const hasNotes = notes.some(Boolean)
  const current = Math.min(index, count - 1)
  if (current !== index) setIndex(current)
  useEffect(() => {
    if (visible) list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, visible, rail])

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.target as Node) || event.target instanceof HTMLInputElement || event.altKey || event.ctrlKey || event.metaKey) return
    const next = steppedSlide(event.key, current, count)
    if (next === undefined) return
    const thumbnail = list.current?.children[next]
    if (thumbnail instanceof HTMLElement) thumbnail.focus({ preventScroll: true })
    else event.currentTarget.focus({ preventScroll: true })
    setIndex(next)
    event.preventDefault()
  }
  const present = (from: number) => {
    setIndex(from)
    setPresenting(true)
  }

  return <div tabIndex={-1} className="@container flex min-h-0 flex-1 flex-col outline-none" onKeyDown={navigate}>
    <div className="flex h-12 shrink-0 items-center justify-end gap-1.5 px-3">
      {rail ? null : <button type="button" aria-label="Show slides" className={`${pill} mr-auto gap-1.5 bg-surface px-3 tabular-nums`} onClick={() => setRail(true)}>
        <PanelLeft size={15} />{current + 1} / {count}
      </button>}
      {onSend ? <button type="button" aria-pressed={asking} title="Ask for changes" className={`${pill} group gap-1.5 bg-surface px-3 aria-[pressed=false]:text-ink-3`} onClick={() => setAsking(!asking)}>
        <SquareDashedMousePointer size={15} className="group-aria-pressed:text-blue-500" /><span className="@max-md:hidden">Ask for changes</span>
      </button> : null}
      <div className="flex shrink-0 items-center rounded-full bg-surface">
        <PillMenu label="Zoom" button={<>{zoom === 'fit' ? 'Fit' : zoom + '%'}<ChevronDown size={14} className="text-ink-3" /></>}>
          {close => ['fit' as const, ...zooms].map(value => <MenuRow key={value} role="menuitemradio" selected={zoom === value} autoFocus={zoom === value} onClick={() => {
            setZoom(value)
            close()
          }}>{value === 'fit' ? 'Fit' : value + '%'}</MenuRow>)}
        </PillMenu>
        <span aria-hidden className="h-4 w-px bg-border" />
        <button type="button" aria-label="Present" title="Present from this slide" className={`${pill} gap-1.5 pr-1.5 pl-2.5`} onClick={() => present(current)}>
          <Play size={14} /><span className="@max-md:hidden">Present</span>
        </button>
        <PillMenu label="Presentation options" button={<ChevronDown size={14} className="text-ink-3" />} narrow>
          {close => <>
            <ActionRow onClose={close} action={{ label: 'From current slide', onSelect: () => present(current) }} />
            <ActionRow onClose={close} action={{ label: 'From beginning', onSelect: () => present(0) }} />
          </>}
        </PillMenu>
      </div>
      <button type="button" aria-label="Download" title="Download" className={`${pill} w-8 bg-surface`} onClick={download}><Download size={15} /></button>
    </div>
    <div className="flex min-h-0 flex-1 gap-1 px-3 pb-3">
      {rail ? <nav aria-label="Slides" className="flex max-h-full w-[clamp(6rem,18%,10.5rem)] shrink-0 flex-col self-center rounded-2xl bg-surface">
        <div className="flex h-10 shrink-0 items-center justify-between pr-1.5 pl-3.5 text-xs text-ink-3">
          {count} {count === 1 ? 'slide' : 'slides'}
          <IconButton size="xs" aria-label="Hide slides" title="Hide slides" onClick={() => setRail(false)}><PanelLeft size={15} /></IconButton>
        </div>
        <div ref={list} className="scrollbar-quiet flex min-h-0 flex-col gap-1 overflow-y-auto px-1.5 pb-1.5">
          {model.slides.map((slide, position) => <button key={slide.index} type="button" aria-label={`Slide ${slide.index + 1}`} aria-current={current === position ? 'page' : undefined}
            className="group flex shrink-0 cursor-pointer items-start gap-2 rounded-xl p-1.5 pl-1 text-left text-xs text-ink-3 tabular-nums transition-colors duration-150 hover:bg-list-hover aria-[current=page]:bg-blue-500/10 aria-[current=page]:text-blue-500"
            onClick={() => setIndex(position)}>
            <span className="w-3.5 shrink-0 text-right">{slide.index + 1}</span>
            <SlideThumbnail model={model} slide={slide} />
          </button>)}
        </div>
      </nav> : null}
      <PptxSlide key={`${version}:${current}`} model={model} slide={model.slides[current]} path={path} zoom={zoom} onSend={asking ? onSend : undefined}
        below={hasNotes ? notesOpen ? '11rem' : '2.5rem' : undefined}>
        {hasNotes ? <section aria-label="Speaker notes" className="flex flex-col pt-2">
          <button type="button" aria-expanded={notesOpen} className="-mr-2.5 flex h-8 cursor-pointer items-center gap-1.5 self-end rounded-full px-2.5 text-[13px] text-ink-3 transition-colors duration-150 hover:text-ink" onClick={() => setNotesOpen(!notesOpen)}>
            <ChevronDown size={14} className={`transition-transform duration-200 ${notesOpen ? 'rotate-180' : ''}`} />Speaker notes
          </button>
          {notesOpen ? <p className="scrollbar-quiet max-h-32 overflow-y-auto pt-1 text-[13px] leading-relaxed whitespace-pre-wrap text-ink-2 select-text">
            {notes[current] || <span className="text-ink-3">No notes on this slide.</span>}
          </p> : null}
        </section> : null}
      </PptxSlide>
    </div>
    {presenting ? <SlideShow model={model} index={current} onIndex={setIndex} onClose={() => setPresenting(false)} /> : null}
  </div>
}

function PillMenu({ label, button, narrow, children }: { label: string; button: ReactNode; narrow?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return <Popover open={open} onClose={close} placement="below" align="end" trigger={
    <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} className={`${pill} ${narrow ? 'mr-0.5 w-7' : 'gap-1 pr-2 pl-3'}`} onClick={() => setOpen(!open)}>{button}</button>
  }>
    <div role="menu" aria-label={label} ref={focusFirstRow}>{children(close)}</div>
  </Popover>
}
