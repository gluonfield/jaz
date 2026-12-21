import { nativeImage, type WebContents } from 'electron'

type CaptureParams = {
  format?: string
  quality?: number
  clip?: { x: number; y: number; width: number; height: number; scale?: number }
  captureBeyondViewport?: boolean
}

// Chromium clips a capture by emulating a smaller device on the live page, and
// never undoes that when the capture stalls until a navigation or overlaps
// another. Cropping a plain capture leaves the page on screen alone.
export async function captureScreenshot(target: WebContents, params: CaptureParams = {}, sessionId?: string): Promise<{ data: string }> {
  const { clip, captureBeyondViewport, ...plain } = params
  if (captureBeyondViewport) {
    throw new Error('captureBeyondViewport would resize the page on screen. Scroll and capture what is visible instead.')
  }
  if (!clip) {
    return target.debugger.sendCommand('Page.captureScreenshot', plain, sessionId)
  }
  const { format = 'png', quality = 80 } = plain
  if (format !== 'png' && format !== 'jpeg') {
    throw new Error('A clipped capture must be png or jpeg.')
  }
  const { result: { value: page } } = await target.debugger.sendCommand('Runtime.evaluate', {
    expression: '({ x: scrollX, y: scrollY, ratio: devicePixelRatio })',
    returnByValue: true,
  }, sessionId)
  const { data } = await target.debugger.sendCommand('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true }, sessionId)
  // CDP measures a clip from the document's origin in unzoomed pixels.
  const density = page.ratio / target.getZoomFactor()
  const visible = nativeImage.createFromBuffer(Buffer.from(data, 'base64')).crop({
    x: clip.x * density - page.x * page.ratio,
    y: clip.y * density - page.y * page.ratio,
    width: clip.width * density,
    height: clip.height * density,
  })
  if (visible.isEmpty()) {
    throw new Error('The clip is outside the visible page. Scroll it into view first; clip coordinates are relative to the document.')
  }
  const { width, height } = visible.getSize()
  const { scale = 1 } = clip
  const shot = visible.resize({ width: Math.ceil(width * scale), height: Math.ceil(height * scale) })
  return { data: (format === 'jpeg' ? shot.toJPEG(quality) : shot.toPNG()).toString('base64') }
}
