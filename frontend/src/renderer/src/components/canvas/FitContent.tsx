import { memo, useLayoutEffect, useRef, type ReactNode } from 'react'

const SCALE_STEPS = 7
const FIT_EPSILON = 0.5
// Cards containing embedded frames, images, canvas, video, or non-icon graphics
// keep their layout width locked to the card and scale uniformly so widening
// never trips media-query breakpoints or grows aspect-coupled media.
const LOCKED_WIDTH_MEDIA = 'iframe, img:not(.chat-prose-link-icon), video, canvas, svg:not([aria-hidden]):not(.katex *):not(button *)'

function availableHeight(box: HTMLDivElement, flowing: boolean, reserveHost: HTMLElement | null, reserve: string): number {
  if (!flowing) {
    return box.clientHeight
  }
  const maxHeight = Number.parseFloat(reserve)
  if (!Number.isFinite(maxHeight) || !reserveHost) {
    return Number.POSITIVE_INFINITY
  }
  const style = getComputedStyle(reserveHost)
  const chrome =
    Number.parseFloat(style.paddingTop) +
    Number.parseFloat(style.paddingBottom) +
    Number.parseFloat(style.borderTopWidth) +
    Number.parseFloat(style.borderBottomWidth)
  return Math.max(1, maxHeight - chrome)
}

export const FitContent = memo(function FitContent({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const box = container.current!
    const body = content.current!
    const nodeRoot = box.closest<HTMLElement>('.react-flow__node')
    const reserveHost = box.parentElement
    let frame = 0
    let pendingForce = false
    let disposed = false
    let lastKey = ''
    let lastNodeFlowing = nodeRoot?.classList.contains('canvas-flows') ?? false
    let lastNodeReserve = nodeRoot?.style.getPropertyValue('--canvas-reserve') ?? ''
    let mutationObserver: MutationObserver | null = null

    const stateKey = (flowing: boolean, reserve: string) =>
      `${flowing ? 1 : 0}:${box.clientWidth}:${box.clientHeight}:${body.scrollWidth}:${body.scrollHeight}:${reserve}`

    const measure = (force = false) => {
      if (disposed) {
        return
      }
      const flowing = nodeRoot?.classList.contains('canvas-flows') ?? false
      const reserveProp = nodeRoot?.style.getPropertyValue('--canvas-reserve') ?? ''
      const reserve = reserveHost ? getComputedStyle(reserveHost).maxHeight : ''
      lastNodeFlowing = flowing
      lastNodeReserve = reserveProp
      if (!force && stateKey(flowing, reserve) === lastKey) {
        return
      }
      // Clear previous overrides before reading dimensions so negative margins
      // or transforms never feed back into box.clientHeight.
      body.style.transform = ''
      body.style.width = ''
      body.style.marginBottom = ''
      const boxWidth = box.clientWidth
      const boxHeight = availableHeight(box, flowing, reserveHost, reserve)
      if (!boxWidth || !boxHeight) {
        lastKey = ''
        mutationObserver?.takeRecords()
        return
      }
      const naturalWidth = body.scrollWidth
      const naturalHeight = body.scrollHeight
      if (!naturalWidth || !naturalHeight) {
        body.style.transform = 'scale(1)'
        body.style.marginBottom = '0px'
        lastKey = stateKey(flowing, reserve)
        mutationObserver?.takeRecords()
        return
      }
      const widthScale = Math.min(1, boxWidth / naturalWidth)
      const heightScale = Number.isFinite(boxHeight) ? Math.min(1, boxHeight / naturalHeight) : 1
      let scale = Math.min(widthScale, heightScale)

      if (scale < 1 && !body.querySelector(LOCKED_WIDTH_MEDIA)) {
        if (heightScale < widthScale) {
          let lo = scale
          let hi = widthScale
          for (let step = 0; step < SCALE_STEPS; step++) {
            const mid = (lo + hi) / 2
            body.style.width = `${boxWidth / mid}px`
            const fits = body.scrollWidth * mid <= boxWidth + FIT_EPSILON && body.scrollHeight * mid <= boxHeight + FIT_EPSILON
            if (fits) {
              lo = mid
            } else {
              hi = mid
            }
          }
          scale = lo
        }
        body.style.width = `${boxWidth / scale}px`
        const finalWidth = Math.min(scale, boxWidth / body.scrollWidth)
        const finalScale = Number.isFinite(boxHeight) ? Math.min(finalWidth, boxHeight / body.scrollHeight) : finalWidth
        if (finalScale < scale) {
          scale = finalScale
        }
      }

      body.style.transform = `scale(${scale})`
      // A scaled body keeps its unscaled height in layout; trimming the excess
      // lets flowing items hug their content and keeps flex-centred shapes
      // aligned on the visible text box.
      body.style.marginBottom = scale < 1 ? `${body.scrollHeight * (scale - 1)}px` : '0px'
      lastKey = stateKey(flowing, reserve)
      mutationObserver?.takeRecords()
    }

    const schedule = (force = false) => {
      if (disposed) {
        return
      }
      pendingForce = pendingForce || force
      if (frame) {
        return
      }
      frame = requestAnimationFrame(() => {
        const shouldForce = pendingForce
        frame = 0
        pendingForce = false
        measure(shouldForce)
      })
    }

    const onResize = () => schedule(false)
    const onContentChange = () => schedule(true)
    const onMutation = (records: MutationRecord[]) => {
      if (records.some((record) => record.target !== nodeRoot)) {
        schedule(true)
        return
      }
      const flowing = nodeRoot?.classList.contains('canvas-flows') ?? false
      const reserveProp = nodeRoot?.style.getPropertyValue('--canvas-reserve') ?? ''
      if (flowing !== lastNodeFlowing || reserveProp !== lastNodeReserve) {
        schedule(false)
      }
    }

    const resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(box)
    resizeObserver.observe(body)
    mutationObserver = new MutationObserver(onMutation)
    mutationObserver.observe(body, { subtree: true, childList: true, characterData: true, attributes: true })
    if (nodeRoot) {
      mutationObserver.observe(nodeRoot, { attributes: true, attributeFilter: ['style', 'class'] })
    }
    body.addEventListener('load', onContentChange, true)
    const fonts = document.fonts
    fonts?.addEventListener('loadingdone', onContentChange)
    void fonts?.ready.then(onContentChange)
    measure(true)

    return () => {
      disposed = true
      if (frame) {
        cancelAnimationFrame(frame)
      }
      resizeObserver.disconnect()
      mutationObserver?.disconnect()
      body.removeEventListener('load', onContentChange, true)
      fonts?.removeEventListener('loadingdone', onContentChange)
    }
  }, [])

  return (
    <div ref={container} className="canvas-fit">
      <div ref={content} className="canvas-fit-content">{children}</div>
    </div>
  )
})
