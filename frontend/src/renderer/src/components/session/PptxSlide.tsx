import { renderSlide, type PresentationData, type SlideData } from '@gluonfield/pptx-renderer/source'
import { ArrowUp, MessageSquarePlus } from 'lucide-react'
import { useInView } from 'motion/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { layoutRect } from '@/lib/dom/zoom'
import type { SendMessageHandler } from '@/lib/sendMessage'

type Slide = { model: PresentationData; slide: SlideData }
type SlideSelection = { target: HTMLElement; anchor: number; comment?: string }

export function SlideThumbnail({ model, slide }: Slide) {
  const root = useRef<HTMLDivElement>(null)
  const visible = useInView(root, { margin: '160px' })
  return <div ref={root} inert className="mb-1 overflow-hidden rounded-sm shadow-sm ring-1 ring-border group-hover:ring-ink-3 group-aria-[current=page]:ring-2 group-aria-[current=page]:ring-blue-500" style={{ aspectRatio: model.width / model.height }}>
    {visible ? <SlideCanvas model={model} slide={slide} /> : null}
  </div>
}

function SlideCanvas({ model, slide }: Slide) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = root.current!
    const handle = renderSlide(model, slide, {
      externalMedia: 'block',
      pdfjs: false,
      onNodeRendered(element, node, part) {
        element.dataset.pptxTarget = `${part} · ${node.nodeType} #${node.id} “${node.name}”`
      },
    })
    const { element } = handle
    element.querySelectorAll('a[href]').forEach(link => link.removeAttribute('href'))
    element.style.transformOrigin = 'top left'
    host.replaceChildren(element)
    const resize = new ResizeObserver(([entry]) => {
      element.style.transform = `scale(${entry.contentRect.width / model.width})`
    })
    resize.observe(host)
    return () => {
      resize.disconnect()
      handle.dispose()
      element.remove()
    }
  }, [model, slide])
  return <div ref={root} className="size-full overflow-hidden bg-white text-left text-black scheme-light" style={{ font: '16px/normal Arial' }} />
}

function slideContext(path: string, slide: SlideData, target: HTMLElement) {
  const source = `${path} · Slide ${slide.index + 1} (${slide.slidePath})`
  const element = target.dataset.pptxTarget
  if (!element) return source
  const text = target.innerText.trim().slice(0, 1000)
  return [source, element, text].filter(Boolean).join('\n')
}

export function PptxSlide({ model, slide, zoom, path, onSend }: Slide & {
  zoom: number
  path: string
  onSend?: SendMessageHandler
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<SlideSelection>()
  const dismiss = () => setSelection(undefined)
  const hover = (target: HTMLElement, clientX?: number) => {
    if (!onSend || selection?.comment !== undefined || target === selection?.target) return
    // Keep a direct path to the button even at the edge of a wide text box.
    const { left, width } = target.getBoundingClientRect()
    const anchor = clientX === undefined || !width ? 0.5 : (clientX - left) / width
    setSelection({ target, anchor })
  }
  const aspectRatio = model.width / model.height
  return <div className="relative min-w-0 flex-1 overflow-hidden" onPointerLeave={() => {
    if (selection?.comment === undefined) dismiss()
  }} onKeyDown={event => {
    if (event.key === 'Escape' && selection) {
      event.stopPropagation()
      dismiss()
    }
  }}>
    <div ref={viewport} className="scrollbar-quiet absolute inset-0 flex overflow-auto bg-ink/[0.035] p-3 [container-type:size]">
      <div className="relative m-auto shrink-0 shadow-md outline-1 outline-black/10" tabIndex={0} role="region"
        aria-label={`Slide ${slide.index + 1} of ${model.slides.length}`}
        style={{ aspectRatio, width: `min(${zoom}cqw, ${zoom * aspectRatio}cqh)` }}
        onFocus={event => {
          if (event.currentTarget.matches(':focus-visible')) hover(event.currentTarget)
        }}
        onPointerOver={event => {
          if (event.target instanceof Element) hover(event.target.closest<HTMLElement>('[data-pptx-target]') ?? event.currentTarget, event.clientX)
        }}>
        <SlideCanvas model={model} slide={slide} />
      </div>
    </div>
    {selection && onSend ? <ChangeRequest {...selection} viewport={viewport.current!} setComment={comment => setSelection({ ...selection, comment })} dismiss={dismiss} send={text => {
      const context = slideContext(path, slide, selection.target)
      void onSend(text, { contexts: [{ id: crypto.randomUUID(), type: 'selection', text: context }] })
      dismiss()
    }} /> : null}
  </div>
}

function ChangeRequest({ target, anchor, viewport, comment, setComment, dismiss, send }: SlideSelection & {
  viewport: HTMLElement
  setComment: (value: string) => void
  dismiss: () => void
  send: (text: string) => void
}) {
  const outline = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const position = () => {
      const frame = layoutRect(viewport)
      const rect = layoutRect(target)
      const left = rect.left - frame.left
      const top = rect.top - frame.top
      Object.assign(outline.current!.style, { left: left + 'px', top: top + 'px', width: rect.width + 'px', height: rect.height + 'px' })
      const half = bar.current!.offsetWidth / 2 + 4
      bar.current!.style.left = Math.max(half, Math.min(frame.width - half, left + rect.width * anchor)) + 'px'
      bar.current!.style.top = Math.max(4, Math.min(frame.height, top) - bar.current!.offsetHeight) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(viewport)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    observer.observe(bar.current!)
    observer.observe(target)
    viewport.addEventListener('scroll', position)
    return () => {
      viewport.removeEventListener('scroll', position)
      observer.disconnect()
    }
  }, [target, anchor, viewport])
  return <>
    <div ref={outline} className="pointer-events-none absolute outline-2 outline-blue-500" />
    <div ref={bar} className="absolute max-w-[calc(100%-12px)] -translate-x-1/2 pb-2">
      {comment === undefined ? <button type="button" aria-label="Ask for changes" onClick={() => setComment('')}
        className="flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-2 text-xs font-medium whitespace-nowrap text-ink shadow-lg hover:bg-surface-2">
        <MessageSquarePlus size={14} />Ask for changes
      </button> : <form className="flex w-76 max-w-full items-center gap-1 rounded-xl border border-border bg-surface py-1 pr-1 pl-3 shadow-lg"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) dismiss()
        }}
        onSubmit={event => {
          event.preventDefault()
          if (comment.trim()) send(comment.trim())
        }}>
        <input autoFocus value={comment} onChange={event => setComment(event.target.value)}
          placeholder="Describe your changes…" aria-label="Describe your changes" className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3" />
        <IconButton type="submit" aria-label="Send change request" variant="primary" disabled={!comment.trim()} onMouseDown={event => event.preventDefault()}><ArrowUp size={17} /></IconButton>
      </form>}
    </div>
  </>
}
