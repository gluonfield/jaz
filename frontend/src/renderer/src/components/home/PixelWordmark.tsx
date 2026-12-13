import { useLayoutEffect, useRef } from 'react'
import { useColorTheme } from '@/lib/appearanceScheme'
import { useTheme } from '@/lib/theme'

const FONT = '670 256px "Inter Variable", system-ui, sans-serif'

function letterMask(text: string) {
  const mask = new OffscreenCanvas(1, 1)
  const pen = mask.getContext('2d')!
  pen.font = FONT
  pen.letterSpacing = '-4px'
  const m = pen.measureText(text)
  const width = m.actualBoundingBoxLeft + m.actualBoundingBoxRight
  const height = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent
  const line = Math.max(226, height)
  const scale = Math.min(68 / line, 950 / Math.max(1, width))
  const pad = Math.ceil(0.24 * line * scale)
  mask.width = Math.ceil(width * scale) + 2 * pad
  mask.height = Math.round(line * scale) + 2 * pad
  pen.font = FONT
  pen.letterSpacing = '-4px'
  pen.translate(mask.width / 2, mask.height / 2)
  pen.scale(scale, scale)
  pen.fillText(text, m.actualBoundingBoxLeft - width / 2, m.actualBoundingBoxAscent - height / 2)
  return pen.getImageData(0, 0, mask.width, mask.height)
}

function paint(canvas: HTMLCanvasElement, text: string) {
  const { width, height, data } = letterMask(text)
  const pitch = Math.min(5, Math.floor(1536 / width))
  canvas.width = width * pitch
  canvas.height = height * pitch
  const ctx = canvas.getContext('2d')!
  const style = getComputedStyle(canvas)
  const ink = style.getPropertyValue('--color-ink')
  const accent = style.getPropertyValue('--color-primary')
  const inside = (i: number) => data[i * 4 + 3] > 126
  let seed = 786
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.sin(Math.PI * 2 * random())

  ctx.scale(pitch, pitch)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (!inside(i)) continue
      const edge = !inside(i + 1) || !inside(i - 1) || !inside(i + width) || !inside(i - width)
      const scatter = 0.18 + 0.12 * Math.sin((5 * x + 4 * y) / 68)
      if (edge && random() < scatter * height / 102) {
        const size = 0.45 + random() * 0.46
        const dx = Math.round(Math.abs(normal()) * 3)
        const dy = Math.round(normal() * 1.45)
        ctx.fillStyle = accent
        ctx.globalAlpha = 0.32 + random() * 0.65
        ctx.fillRect(x + dx, y + dy, size, size)
      } else {
        ctx.fillStyle = ink
        ctx.globalAlpha = 1
        ctx.fillRect(x, y, 1, 1)
      }
    }
  }
}

export function PixelWordmark({ text }: { text: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { resolved } = useTheme()
  const theme = useColorTheme()
  useLayoutEffect(() => {
    const el = canvas.current!
    paint(el, text)
    if (document.fonts.check(FONT, text)) return
    let cancelled = false
    void document.fonts.ready.then(() => {
      if (!cancelled) paint(el, text)
    })
    return () => {
      cancelled = true
    }
  }, [text, resolved, theme])
  return <canvas ref={canvas} role="img" aria-label={text} className="size-full object-contain" />
}
