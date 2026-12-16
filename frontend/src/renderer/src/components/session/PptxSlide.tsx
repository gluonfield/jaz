import { renderSlide, type PresentationData, type SlideData } from '@gluonfield/pptx-renderer/source'
import { ArrowUp, SquareDashedMousePointer, X } from 'lucide-react'
import { useInView } from 'motion/react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { layoutRect } from '@/lib/dom/zoom'
import type { SendMessageHandler } from '@/lib/sendMessage'

type Slide = { model: PresentationData; slide: SlideData }
type SlideSelection = { target: HTMLElement; comment?: string }
type Point = { x: number; y: number }
export type Zoom = 'fit' | number

const slideSteps: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }

export function steppedSlide(key: string, current: number, count: number) {
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  const step = slideSteps[key]
  return step === undefined ? undefined : Math.max(0, Math.min(count - 1, current + step))
}

export function SlideThumbnail({ model, slide }: Slide) {
  const root = useRef<HTMLDivElement>(null)
  const visible = useInView(root, { margin: '160px' })
  return <div ref={root} inert className="min-w-0 flex-1 overflow-hidden rounded-md ring-1 ring-ink/10 transition-shadow duration-150 group-hover:ring-ink-3 group-aria-[current=page]:ring-2 group-aria-[current=page]:ring-blue-500" style={{ aspectRatio: model.width / model.height }}>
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

// Whether the pointer, since it last touched the targeted shape at `from`,
// stays within the hull between that point and the action, so travelling
// to the action over other shapes keeps the target.
function headingFor(from: Point, to: Point, action: DOMRect) {
  const corners = [{ x: action.left - 12, y: action.top }, { x: action.right + 12, y: action.top }, { x: action.right + 12, y: action.bottom }, { x: action.left - 12, y: action.bottom }]
  const side = (a: Point, b: Point) => Math.sign((b.x - a.x) * (to.y - a.y) - (b.y - a.y) * (to.x - a.x))
  return corners.some((corner, index) => {
    const next = corners[(index + 1) % 4]
    const sides = [side(from, corner), side(corner, next), side(next, from)]
    return !sides.includes(1) || !sides.includes(-1)
  })
}

// `children` sit under the slide; `below` is the height a fitted slide leaves them.
export function PptxSlide({ model, slide, zoom, path, onSend, below = '0px', children }: Slide & {
  zoom: Zoom
  path: string
  onSend?: SendMessageHandler
  below?: string
  children?: ReactNode
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const action = useRef<HTMLDivElement>(null)
  const touched = useRef<Point>(undefined)
  const [selection, setSelection] = useState<SlideSelection>()
  const dismiss = () => setSelection(undefined)
  const hover = (target: HTMLElement) => {
    if (onSend && selection?.comment === undefined && target !== selection?.target) setSelection({ target })
  }
  const track = (event: PointerEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return
    const target = event.target.closest<HTMLElement>('[data-pptx-target]') ?? event.currentTarget
    const point = { x: event.clientX, y: event.clientY }
    const bar = action.current?.getBoundingClientRect()
    if (target !== selection?.target && touched.current && bar && headingFor(touched.current, point, bar)) return
    touched.current = point
    hover(target)
  }
  const aspectRatio = model.width / model.height
  return <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" onPointerLeave={() => {
    if (selection?.comment === undefined) dismiss()
  }} onKeyDown={event => {
    if (event.key === 'Escape' && selection) {
      event.stopPropagation()
      dismiss()
    }
  }}>
    <div ref={viewport} className="scrollbar-quiet absolute inset-0 flex overflow-auto px-6 py-4 [container-type:size]">
      <div className="m-auto flex shrink-0 flex-col" style={{ width: zoom === 'fit' ? `min(100cqw, ${aspectRatio} * (100cqh - ${below}))` : `${model.width * zoom / 100}px` }}>
        <div className="relative min-h-0 shadow-[0_1px_2px_rgb(0_0_0/0.06),0_8px_24px_-6px_rgb(0_0_0/0.16)] outline-1 outline-ink/10" tabIndex={0} role="region"
          aria-label={`Slide ${slide.index + 1} of ${model.slides.length}`} style={{ aspectRatio }}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible')) hover(event.currentTarget)
          }}
          onPointerOver={track} onPointerMove={track}>
          <SlideCanvas model={model} slide={slide} />
        </div>
        {children}
      </div>
    </div>
    {selection && onSend ? <ChangeRequest {...selection} action={action} viewport={viewport.current!} setComment={comment => setSelection({ ...selection, comment })} dismiss={dismiss} send={text => {
      const context = slideContext(path, slide, selection.target)
      void onSend(text, { contexts: [{ id: crypto.randomUUID(), type: 'selection', text: context }] })
      dismiss()
    }} /> : null}
  </div>
}

function ChangeRequest({ target, action, viewport, comment, setComment, dismiss, send }: SlideSelection & {
  action: RefObject<HTMLDivElement | null>
  viewport: HTMLElement
  setComment: (value: string) => void
  dismiss: () => void
  send: (text: string) => void
}) {
  const outline = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = action.current!
    const position = () => {
      const frame = layoutRect(viewport)
      const rect = layoutRect(target)
      const left = Math.round(rect.left - frame.left)
      const top = Math.round(rect.top - frame.top)
      Object.assign(outline.current!.style, { left: left + 'px', top: top + 'px', width: Math.round(rect.width) + 'px', height: Math.round(rect.height) + 'px' })
      const half = bar.offsetWidth / 2 + 6
      bar.style.left = Math.max(half, Math.min(frame.width - half, left + rect.width / 2)) + 'px'
      bar.style.top = Math.max(6, Math.min(frame.height, top) - bar.offsetHeight) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(viewport)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    observer.observe(bar)
    observer.observe(target)
    viewport.addEventListener('scroll', position)
    return () => {
      viewport.removeEventListener('scroll', position)
      observer.disconnect()
    }
  }, [target, action, viewport])
  const composing = comment !== undefined
  return <>
    <div ref={outline} className="pointer-events-none absolute outline-[1.5px] outline-blue-500 outline-solid" />
    <div ref={action} className="absolute max-w-[calc(100%-12px)] -translate-x-1/2 pb-2">
      <form data-composing={composing || undefined}
        className="flex h-9 w-auto max-w-full origin-bottom items-center overflow-hidden rounded-full bg-neutral-900 text-white shadow-[0_8px_24px_-4px_rgb(0_0_0/0.35)] ring-1 ring-white/10 transition-[width,height,opacity,scale] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] [interpolate-size:allow-keywords] starting:scale-95 starting:opacity-0 data-composing:h-10 data-composing:w-80 motion-reduce:transition-opacity"
        onBlur={event => {
          const form = event.currentTarget
          requestAnimationFrame(() => {
            if (!form.contains(document.activeElement)) dismiss()
          })
        }}
        onSubmit={event => {
          event.preventDefault()
          if (comment?.trim()) send(comment.trim())
        }}>
        {composing ? <>
          <input autoFocus value={comment} onChange={event => setComment(event.target.value)}
            placeholder="Describe your changes…" aria-label="Describe your changes"
            className="h-full min-w-0 flex-1 bg-transparent pl-4 text-[14px] text-white caret-blue-400 outline-none transition-[opacity,filter] duration-200 placeholder:text-white/50 starting:opacity-0 starting:blur-[2px]" />
          <button type="submit" aria-label="Send change request" disabled={!comment.trim()} onMouseDown={event => event.preventDefault()}
            className="mr-1 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-white text-neutral-900 transition-[background-color,color,scale] duration-150 active:scale-95 disabled:cursor-default disabled:bg-white/20 disabled:text-white/70">
            <ArrowUp size={17} strokeWidth={2.25} />
          </button>
        </> : <button type="button" aria-label="Ask for changes" onClick={() => setComment('')}
          className="flex h-full cursor-pointer items-center gap-2 px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 hover:bg-white/10">
          <SquareDashedMousePointer size={15} />Ask for changes
        </button>}
      </form>
    </div>
  </>
}

export function SlideShow({ model, start, onClose }: {
  model: PresentationData
  start: number
  onClose: (index: number) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(start)
  const count = model.slides.length
  const current = Math.min(index, count - 1)
  const close = useEffectEvent(() => onClose(current))
  useEffect(() => {
    const element = root.current!
    element.focus()
    element.requestFullscreen?.().catch(() => {})
    const exited = () => {
      if (!document.fullscreenElement) close()
    }
    document.addEventListener('fullscreenchange', exited)
    return () => {
      document.removeEventListener('fullscreenchange', exited)
      if (document.fullscreenElement === element) void document.exitFullscreen()
    }
  }, [])
  const aspectRatio = model.width / model.height
  return createPortal(<div ref={root} role="dialog" aria-modal="true" aria-label="Slideshow" tabIndex={-1} data-escape-surface=""
    className="fixed inset-0 z-(--z-modal) flex bg-black outline-none transition-opacity duration-200 [container-type:size] starting:opacity-0"
    onClick={() => setIndex(Math.min(current + 1, count - 1))}
    onKeyDown={event => {
      const next = steppedSlide(event.key === ' ' ? 'ArrowRight' : event.key, current, count)
      if (next === undefined && event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (next === undefined) onClose(current)
      else setIndex(next)
    }}>
    <div className="m-auto" style={{ aspectRatio, width: `min(100cqw, ${100 * aspectRatio}cqh)` }}>
      <SlideCanvas model={model} slide={model.slides[current]} />
    </div>
    <p aria-live="polite" className="sr-only">Slide {current + 1} of {count}</p>
    <button type="button" aria-label="End slideshow" title="End slideshow (Esc)" onClick={event => {
      event.stopPropagation()
      onClose(current)
    }} className="absolute top-4 right-4 grid size-9 cursor-pointer place-items-center rounded-full text-white/40 transition-colors duration-150 hover:bg-white/10 hover:text-white">
      <X size={18} />
    </button>
  </div>, document.body)
}
