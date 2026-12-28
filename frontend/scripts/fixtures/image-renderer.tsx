import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { MediaFileView } from '@/components/session/MediaFileView'

const root = createRoot(document.body.appendChild(document.createElement('div')))
const show = async (width: number, height: number) => {
  const url = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`
  flushSync(() => root.render(
    <div style={{ width: 540, height: 420 }}>
      <MediaFileView path={`picture-${width}.svg`} source={() => url} kind="image" visible />
    </div>,
  ))
  await document.querySelector('img')!.decode()
  await new Promise(requestAnimationFrame)
}

function measure() {
  const image = document.querySelector('img')!
  const { x, y, width, height } = image.getBoundingClientRect()
  const box = image.parentElement!
  return { x, y, width, height, available: box.clientWidth, scroll: box.scrollTop, overflow: box.scrollHeight - box.clientHeight }
}

Object.assign(window, { show, measure })
