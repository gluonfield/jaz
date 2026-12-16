import { renderSlide, type PresentationData, type SlideData, type SlideHandle } from '@gluonfield/pptx-renderer/source'
import { ArrowUp, MessageSquarePlus } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { layoutRect } from '@/lib/dom/zoom'
import type { SendMessageHandler } from '@/lib/sendMessage'

type Slide = { model: PresentationData; slide: SlideData }

export function SlideCanvas({ model, slide, thumbnail = false }: Slide & { thumbnail?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = root.current!
    let handle: SlideHandle | undefined
    const scale = () => {
      if (handle) handle.element.style.transform = `scale(${layoutRect(host).width / model.width})`
    }
    const resize = new ResizeObserver(scale)
    const mount = () => {
      if (handle) return
      handle = renderSlide(model, slide, {
        externalMedia: 'block',
        pdfjs: false,
        onNodeRendered: thumbnail ? undefined : (element, node, part) => {
          element.dataset.pptxTarget = `${part} · ${node.nodeType} #${node.id} “${node.name}”`
        },
      })
      const { element } = handle
      element.querySelectorAll('a[href]').forEach(link => link.removeAttribute('href'))
      element.style.transformOrigin = 'top left'
      host.replaceChildren(element)
      scale()
      resize.observe(host)
    }
    const unmount = () => {
      resize.disconnect()
      handle?.dispose()
      handle = undefined
      host.replaceChildren()
    }
    if (!thumbnail) {
      mount()
      return unmount
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) mount()
      else unmount()
    }, { rootMargin: '160px' })
    observer.observe(host)
    return () => {
      observer.disconnect()
      unmount()
    }
  }, [model, slide, thumbnail])
  return <div ref={root} inert={thumbnail} className="size-full overflow-hidden bg-white text-left text-black scheme-light" style={{ font: '16px/normal Arial' }} />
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
  const [fit, setFit] = useState(0)
  const [target, setTarget] = useState<HTMLElement>()
  const [comment, setComment] = useState<string>()
  const composing = comment !== undefined
  const dismiss = () => {
    setTarget(undefined)
    setComment(undefined)
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => {
      if (contentRect.width && contentRect.height) setFit(Math.min(contentRect.width / model.width, contentRect.height / model.height))
    })
    observer.observe(viewport.current!)
    return () => observer.disconnect()
  }, [model])
  const scale = fit * zoom / 100
  return <div className="relative min-w-0 flex-1 overflow-hidden" onPointerLeave={() => {
    if (!composing) setTarget(undefined)
  }} onKeyDown={event => {
    if (event.key === 'Escape' && target) {
      event.stopPropagation()
      dismiss()
    }
  }}>
    <div ref={viewport} className="scrollbar-quiet absolute inset-0 flex overflow-auto bg-ink/[0.035] p-3">
      {fit > 0 ? <div className="relative m-auto shrink-0 shadow-md outline-1 outline-black/10" tabIndex={0} role="region"
        aria-label={`Slide ${slide.index + 1} of ${model.slides.length}`}
        style={{ width: model.width * scale, height: model.height * scale }}
        onFocus={event => {
          if (onSend && event.currentTarget.matches(':focus-visible')) setTarget(event.currentTarget)
        }}
        onPointerOver={event => {
          if (!onSend || composing || !(event.target instanceof Element)) return
          setTarget(event.target.closest<HTMLElement>('[data-pptx-target]') ?? event.currentTarget)
        }}>
        <SlideCanvas model={model} slide={slide} />
      </div> : null}
    </div>
    {target && onSend ? <ChangeRequest target={target} viewport={viewport.current!} comment={comment} setComment={setComment} dismiss={dismiss} send={text => {
      void onSend(text, { contexts: [{ id: crypto.randomUUID(), type: 'selection', text: slideContext(path, slide, target) }] })
      dismiss()
    }} /> : null}
  </div>
}

function ChangeRequest({ target, viewport, comment, setComment, dismiss, send }: {
  target: HTMLElement
  viewport: HTMLElement
  comment?: string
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
      bar.current!.style.left = Math.max(half, Math.min(frame.width - half, left + rect.width / 2)) + 'px'
      bar.current!.style.top = Math.max(4, Math.min(frame.height - 50, top - bar.current!.offsetHeight)) + 'px'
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
  }, [target, viewport])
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
