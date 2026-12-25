import { expect, test } from 'bun:test'

test('Markdown documents reuse sandboxed Jaz artifacts only for explicit live fences', async () => {
  const worker = new globalThis.Worker(new globalThis.URL('./MarkdownArtifact.worker.mjs', import.meta.url).href)
  try {
    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data)
      worker.onerror = reject
    })
    const decode = (text) => text.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
    for (const html of [...result.live, result.full, result.svg, result.published]) {
      expect(html).toContain('<iframe')
      expect(html).toContain('title="Counter"')
      expect(html).toContain('sandbox="allow-scripts allow-forms"')
      expect(html).toContain('referrerPolicy="no-referrer"')
      const document = decode(html.match(/srcDoc="([^"]+)"/)[1])
      expect(document).toContain('Content-Security-Policy')
      expect(document).toContain('jaz:artifact-height')
      expect(document).toContain('--color-ink:#222')
      expect(document).not.toContain('ticket=')
      if (html !== result.svg) expect(document).toContain(result.code)
    }
    expect(result.page).toContain('sandbox="allow-scripts allow-forms"')
    expect(result.page).toContain('referrerPolicy="no-referrer"')
    expect(result.page).not.toContain('jaz:artifact-resolve-asset')
    expect(result.partial).not.toContain('<iframe')
    expect(result.drawing).toContain('<img')
    expect(result.drawing).toContain('data:image/svg+xml')
    expect(result.drawing).not.toContain('<iframe')
    for (const html of result.live) expect(html).toContain('class="katex"')
    for (const html of [...result.plain, result.outside, result.preview, result.card, result.hidden]) expect(html).not.toContain('<iframe')
    for (const html of [result.preview, result.card, result.hidden]) {
      expect(html).toContain('Counter · Interactive widget')
      expect(html).not.toContain('const pattern')
    }
    for (const html of result.plain) expect(decode(html)).toContain('const pattern')
    expect(result.canvasMarkdown).toContain('<iframe')
    expect(result.canvasMarkdown).toContain('title="Plan"')
    expect(result.canvasMarkdown).toContain('<figure')
    expect(result.canvasMarkdown).toContain('Clinics')
    const canvasArtifactDoc = decode(result.canvasMarkdown.match(/srcDoc="([^"]+)"/)[1])
    expect(canvasArtifactDoc).toContain('jaz:canvas-wheel')
    expect(canvasArtifactDoc).toContain('viewBox="0 0 720 225"')
    expect(canvasArtifactDoc).not.toContain('transform-origin:top left')
  } finally {
    worker.terminate()
  }
})
