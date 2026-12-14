const SVG_DATA_URL = /^data:image\/svg\+xml[^,]*?(;base64)?,/i
const PAINT = /\b(?:fill|stroke|stop-color)\s*[:=]\s*["']?\s*([^"';\s>)}]+)/gi
// Clip paths, masks and dark-scheme overrides add no colour of their own.
const UNPAINTED = /<(clipPath|mask)\b[\s\S]*?<\/\1>|@media[^{]*prefers-color-scheme[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi

// A glyph is an SVG drawn in one neutral ink: currentColor, black, white or a
// grey. Hosts recolour it like their own icons. A brand colour, a second
// colour, a gradient or an embedded image makes it a logo.
export function isGlyph(src: string): boolean {
  const svg = svgSource(src)?.replace(UNPAINTED, '')
  if (!svg || /<image\b/i.test(svg)) return false
  // Shapes that set no fill of their own are drawn black.
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? ''
  const paints = new Set(/\bfill\s*[:=]/i.test(root) ? [] : ['#000000'])
  for (const [, paint] of svg.matchAll(PAINT)) {
    const value = canonicalPaint(paint.toLowerCase())
    if (value !== 'none' && value !== 'transparent') paints.add(value)
  }
  const [ink, ...others] = paints
  return others.length === 0 && (!ink || neutral(ink))
}

function canonicalPaint(paint: string): string {
  if (paint === 'currentcolor' || paint === 'black') return '#000000'
  if (paint === 'white') return '#ffffff'
  return /^#[0-9a-f]{3}$/.test(paint) ? `#${[...paint.slice(1)].map((digit) => digit + digit).join('')}` : paint
}

function neutral(paint: string): boolean {
  if (!/^#[0-9a-f]{6}$/.test(paint)) return false
  const channels = [1, 3, 5].map((i) => parseInt(paint.slice(i, i + 2), 16))
  return Math.max(...channels) - Math.min(...channels) <= 24
}

function svgSource(src: string): string | undefined {
  const header = SVG_DATA_URL.exec(src)
  if (!header) return undefined
  const body = src.slice(header[0].length)
  try {
    return header[1] ? atob(body) : decodeURIComponent(body)
  } catch {
    return undefined
  }
}
