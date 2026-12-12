let canvas: CanvasRenderingContext2D | undefined

// Centres a marker by its ink, where a line box leaves a "g" low. The label is
// an SVG text anchored in the middle of a viewBox centred on 0,0.
export function centerMarker(label: SVGTextElement | null) {
  if (!label) return
  canvas ??= document.createElement('canvas').getContext('2d')!
  const { fontWeight, fontSize, fontFamily } = getComputedStyle(label)
  canvas.font = `${fontWeight} ${fontSize} ${fontFamily}`
  const ink = canvas.measureText(label.textContent)
  label.setAttribute('y', String((ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2))
}
