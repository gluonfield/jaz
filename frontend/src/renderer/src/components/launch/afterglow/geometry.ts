export const LETTER_COUNT = 44_000
export const FIELD_COUNT = 102_400
export const LINE_COUNT = 6_500

// The two vertices of a streak share a particle seed. Only the tail flag differs.
export function seeds() {
  const dots = new Float32Array(FIELD_COUNT * 8)
  for (let i = 0; i < dots.length; i += 8) {
    const radius = Math.sqrt(-2 * Math.log(1 - Math.random()))
    const angle = Math.random() * Math.PI * 2
    for (let j = 0; j < 4; j++) dots[i + j] = Math.random()
    dots[i + 4] = Math.cos(angle) * radius
    dots[i + 5] = Math.sin(angle) * radius
    dots[i + 6] = Math.random()
    dots[i + 7] = Math.random()
  }
  const lines = new Float32Array(LINE_COUNT * 16)
  for (let i = 0; i < LINE_COUNT; i++) {
    const seed = dots.subarray(i * 8, i * 8 + 8)
    lines.set(seed, i * 16)
    lines.set(seed, i * 16 + 8)
    lines[i * 16 + 7] = 0
    lines[i * 16 + 15] = 1
  }
  return { dots, lines }
}

// Sample the shaped glyphs once, in units of font size. Resizing only changes the scale.
export function lettering(text: string) {
  const canvas = document.createElement('canvas')
  const pen = canvas.getContext('2d')!
  const em = 256
  const font = `600 ${em}px "Inter Variable", system-ui, sans-serif`
  pen.font = font
  pen.letterSpacing = '-10px'
  const metrics = pen.measureText(text)
  const width = metrics.actualBoundingBoxRight + metrics.actualBoundingBoxLeft
  const height = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent
  const scale = Math.min(1, 1600 / width, 400 / height)
  const w = Math.ceil(width * scale) + 2
  const h = Math.ceil(height * scale) + 2
  canvas.width = w
  canvas.height = h
  pen.font = font
  pen.letterSpacing = '-10px'
  pen.scale(scale, scale)
  pen.fillText(text, metrics.actualBoundingBoxLeft + 1 / scale, metrics.actualBoundingBoxAscent + 1 / scale)
  const pixels = pen.getImageData(0, 0, w, h).data
  const ink = new Uint32Array(w * h)
  let count = 0
  for (let i = 0; i < ink.length; i++) {
    if (pixels[i * 4 + 3] > 96) ink[count++] = i
  }
  if (!count) throw new Error('No visible characters in the launch title')
  const points = new Float32Array(LETTER_COUNT * 2)
  for (let i = 0; i < points.length; i += 2) {
    const pixel = ink[Math.floor(Math.random() * count)]
    points[i] = ((pixel % w) + Math.random() - w / 2) / (em * scale)
    points[i + 1] = (h / 2 - Math.floor(pixel / w) - Math.random()) / (em * scale)
  }
  return { points, width: width / em, height: height / em }
}
