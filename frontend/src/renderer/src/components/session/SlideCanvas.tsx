import { renderSlide, type PresentationData, type SlideData } from '@gluonfield/pptx-renderer/source'
import { useLayoutEffect, useRef } from 'react'

export function SlideCanvas({ model, slide }: { model: PresentationData; slide: SlideData }) {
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
