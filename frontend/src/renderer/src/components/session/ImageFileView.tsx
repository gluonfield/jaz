import { Minus, Plus } from 'lucide-react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { layoutPoint, layoutRect, pinchFactor } from '@/lib/dom/zoom'

type Point = { x: number; y: number }
type Zoom = 'fit' | number

export function ImageFileView({ url, name, onError }: { url: string; name?: string; onError: () => void }) {
  const viewport = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const anchor = useRef<{ point: Point; u: number; v: number } | null>(null)
  const drag = useRef<Point | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState<Zoom>('fit')
  const fit = zoom === 'fit'
  const tall = size.width > 0 && size.height >= 2 * size.width
  const sizing = tall ? 'w-full' : 'max-h-full max-w-full object-contain'
  const cursor = fit && !tall ? 'cursor-zoom-in' : 'cursor-grab active:cursor-grabbing'

  function changeZoom(next: Zoom | { factor: number }, pointer?: Point) {
    if (next === zoom || !size.width) return
    const box = layoutRect(viewport.current!)
    const rect = layoutRect(image.current!)
    if (!rect.width || !rect.height) return
    const point = pointer ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    anchor.current = { point, u: (point.x - rect.left) / rect.width, v: (point.y - rect.top) / rect.height }
    // Several pinch events can arrive between paints. Accumulate all their steps.
    setZoom((previous) => {
      if (typeof next !== 'object') return next
      const scale = previous === 'fit' ? rect.width / size.width : previous
      const minimum = Math.min(0.1, box.width / size.width, box.height / size.height)
      const maximum = Math.max(8, box.width / size.width)
      return Math.max(minimum, Math.min(maximum, scale * next.factor))
    })
  }

  // Keep the same image point under the pointer, even when a centred photo starts overflowing.
  useLayoutEffect(() => {
    if (!anchor.current) return
    const { point, u, v } = anchor.current
    anchor.current = null
    const rect = layoutRect(image.current!)
    viewport.current!.scrollBy(rect.left + rect.width * u - point.x, rect.top + rect.height * v - point.y)
  }, [zoom])

  const pinch = useEffectEvent((event: WheelEvent) => {
    if (!event.ctrlKey) return
    event.preventDefault()
    changeZoom({ factor: pinchFactor(event.deltaY) }, layoutPoint(event.clientX, event.clientY))
  })
  useEffect(() => {
    const box = viewport.current!
    box.addEventListener('wheel', pinch, { passive: false })
    return () => box.removeEventListener('wheel', pinch)
  }, [])

  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div
        ref={viewport}
        className="flex min-h-0 flex-1 overflow-auto overscroll-contain [overflow-anchor:none]"
        onDoubleClick={(event) => changeZoom(zoom === 1 ? 'fit' : 1, layoutPoint(event.clientX, event.clientY))}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.pointerType === 'touch') return
          const box = event.currentTarget
          if (box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) return
          const point = layoutPoint(event.clientX, event.clientY)
          drag.current = { x: point.x + box.scrollLeft, y: point.y + box.scrollTop }
          box.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
          const point = layoutPoint(event.clientX, event.clientY)
          event.currentTarget.scrollTo(drag.current.x - point.x, drag.current.y - point.y)
        }}
        onLostPointerCapture={() => { drag.current = null }}
      >
        <img
          ref={image}
          src={url}
          alt={name}
          referrerPolicy="no-referrer"
          onError={onError}
          onLoad={({ currentTarget }) => setSize({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
          draggable={false}
          style={fit ? undefined : { width: size.width * zoom }}
          className={`m-auto shrink-0 select-none outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10 ${fit ? sizing : 'max-w-none'} ${cursor}`}
        />
      </div>
      <div role="group" aria-label="Image zoom" className="flex items-center gap-0.5 self-center rounded-full bg-surface p-0.5">
        <IconButton aria-label="Zoom out" title="Zoom out" className="pointer-coarse:size-10" onClick={() => changeZoom({ factor: 0.8 })}>
          <Minus size={15} />
        </IconButton>
        <IconButton aria-label="Zoom in" title="Zoom in" className="pointer-coarse:size-10" onClick={() => changeZoom({ factor: 1.25 })}>
          <Plus size={15} />
        </IconButton>
        <span className="mx-1 h-4 w-px bg-border" />
        <Button size="sm" active={fit} aria-pressed={fit} className="pointer-coarse:h-10" onClick={() => changeZoom('fit')}>Fit</Button>
        <Button size="sm" active={zoom === 1} aria-pressed={zoom === 1} className="tabular-nums pointer-coarse:h-10" onClick={() => changeZoom(1)}>100%</Button>
      </div>
    </div>
  )
}
