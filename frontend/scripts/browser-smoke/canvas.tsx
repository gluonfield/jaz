import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { ThreadCanvas } from '@/components/canvas/ThreadCanvas'
import { applyPatch } from '@/components/canvas/board'
import { useCanvasContexts } from '@/components/canvas/useCanvasContexts'
import type { CanvasView } from '@/lib/api/canvas'
import { keys } from '@/lib/query/keys'

export async function exerciseCanvas(): Promise<void> {
  const sessionId = 'canvas-smoke'
  const linkURL = new URL('/canvas-link', location.origin)
  linkURL.hostname = 'localhost'
  const paragraphs = Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1}: This entire document fits inside its canvas item.`).join('\n\n')
  const table = '| # | Capability | Importance | Closed source | Open source | CAS today | Build | Difficulty | Test against |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| 1 | Mouldability | Critical | Mold Wizard | build123d | Draft analysis | Thickness | Medium | SOLIDWORKS |'
  let view: CanvasView = {
    version: '1', dir: '/fixture', edges: [], components: {},
    nodes: [
      { id: 'report', type: 'file', file: 'report.md', x: 0, y: 0, width: 320, height: 260 },
      { id: 'table', type: 'file', file: 'costs.csv', x: 480, y: 0, width: 320, height: 260 },
      { id: 'page', type: 'link', url: linkURL.href, x: 0, y: 440, width: 180, height: 160 },
      { id: 'sticky', type: 'text', text: paragraphs, color: '3', x: 360, y: 440, width: 200, height: 160 },
      { id: 'text', type: 'text', text: paragraphs, x: 600, y: 440, width: 200, height: 160 },
      { id: 'cad', type: 'file', file: 'broken.stl', x: 480, y: 300, width: 320, height: 100 },
      { id: 'artifact', type: 'file', file: 'card.html', x: 840, y: 0, width: 320, height: 260 },
      { id: 'brief', type: 'file', file: 'brief.md', x: 840, y: 300, width: 320, height: 5000 },
    ],
    files: { report: { path: 'report.md', version: '1' }, table: { path: 'costs.csv', version: '1' }, cad: { path: 'broken.stl', version: '1' }, artifact: { path: 'card.html', version: '1' }, brief: { path: 'brief.md', version: '1' } },
  }
  const snapshot = () => ({ version: view.version, dir: view.dir, pages: [{ id: 'page-1', name: 'Page 1', nodes: view.nodes, edges: view.edges, files: view.files, components: view.components }] })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(keys.sessionCanvas(sessionId), snapshot())
  client.setQueryData([...keys.sessionFile(sessionId, 'report.md'), '1'], { content: paragraphs + '\n\n' + table })
  client.setQueryData([...keys.sessionFile(sessionId, 'brief.md'), '1'], { content: 'A short brief.' })
  const csv = Array.from({ length: 40 }, (_, i) => Array.from({ length: 12 }, (_, column) => `Part-${i}-${column}`).join(',')).join('\n')
  const header = Array.from({ length: 12 }, (_, column) => `Column-${column}`).join(',')
  client.setQueryData([...keys.sessionFile(sessionId, 'costs.csv'), '1'], { content: header + '\n' + csv })
  client.setQueryData([...keys.sessionFile(sessionId, 'card.html'), '1'], { content: `
<button id="more">More</button><main>${Array.from({ length: 12 }, (_, i) => `<p>Card row ${i}</p>`).join('')}</main>
<script>
let clicks = 0
const report = () => requestAnimationFrame(() => requestAnimationFrame(() => {
  const last = document.querySelector('main').lastElementChild.getBoundingClientRect()
  const button = document.querySelector('button').getBoundingClientRect()
  parent.postMessage({ type: 'fixture:layout', clicks, bottom: last.bottom, height: innerHeight, button: { x: button.x, y: button.y, width: button.width, height: button.height } }, '*')
}))
window.addEventListener('load', report)
window.addEventListener('resize', report)
document.querySelector('button').onclick = () => {
  clicks++
  document.querySelector('main').insertAdjacentHTML('beforeend', '<p>Added row</p>')
  report()
}
</script>` })
  let artifactLayout: { clicks: number; bottom: number; height: number; button: { x: number; y: number; width: number; height: number } } | undefined
  let linkIdentity: { request: Record<string, string>; referrer: string; userAgent: string } | undefined
  const onArtifactMessage = (event: MessageEvent) => {
    if (event.source === node('artifact')?.querySelector('iframe')?.contentWindow && event.data?.type === 'fixture:layout') {
      artifactLayout = event.data
    }
    if (event.source === node('page')?.querySelector('iframe')?.contentWindow && event.data?.type === 'fixture:canvas-link') {
      linkIdentity = event.data
    }
  }
  const originalFetch = window.fetch
  window.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === `/v1/sessions/${sessionId}/file` && url.searchParams.get('path') === 'broken.stl') {
      return new Response('Invalid STL')
    }
    if (url.pathname !== `/v1/sessions/${sessionId}/canvas`) {
      return originalFetch(input, init)
    }
    if (init?.method === 'PATCH') {
      const change = JSON.parse(String(init.body))
      if (change.page !== 'page-1') throw new Error('Canvas write omitted its page')
      view = { ...applyPatch(view, change), version: String(Number(view.version) + 1) }
      return Response.json({ version: view.version })
    }
    return Response.json(snapshot())
  }
  function Fixture({ inset = 0 }: { inset?: number }) {
    const { bindSelection, onSelect, onPage } = useCanvasContexts({ contexts: [], removeContext: () => {}, replaceContexts: () => {} })
    return <ThreadCanvas sessionId={sessionId} inset={inset} working={false} bindSelection={bindSelection} onSelect={onSelect} onPage={onPage} onPrompt={() => {}} />
  }
  const element = document.createElement('div')
  element.style.cssText = 'position:fixed;inset:0;z-index:1;background:var(--color-bg)'
  document.body.append(element)
  const root = createRoot(element)
  const until = async (check: () => boolean, message = check.toString()) => {
    const deadline = Date.now() + 3000
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error('Canvas: ' + message)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const node = (id: string) => element.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!
  const viewport = () => element.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform
  const zoom = () => Number(viewport().match(/scale\(([^)]+)\)/)![1])
  const fits = (id: string) => {
    const fitted = node(id).querySelector<HTMLElement>('.canvas-fit')!
    const last = [...fitted.querySelectorAll(id === 'table' ? 'td' : 'p')].at(-1)!.getBoundingClientRect()
    const box = fitted.getBoundingClientRect()
    return last.bottom <= box.bottom + 1 && last.right <= box.right + 1 && getComputedStyle(fitted).overflow === 'clip'
  }
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await window.smoke.pointer('mouseMove', Math.round(x), Math.round(y))
    await window.smoke.pointer('mouseDown', Math.round(x), Math.round(y))
    await window.smoke.pointer('mouseMove', Math.round(x + dx / 2), Math.round(y + dy / 2))
    await window.smoke.pointer('mouseMove', Math.round(x + dx), Math.round(y + dy))
    await window.smoke.pointer('mouseUp', Math.round(x + dx), Math.round(y + dy))
  }
  const select = async (id: string) => {
    const r = node(id).getBoundingClientRect()
    await drag(r.x + r.width / 2, r.y + r.height / 2, 0, 0)
    await until(() => node(id).classList.contains('selected'))
  }
  try {
    window.addEventListener('message', onArtifactMessage)
    let firstSeen = ''
    const watchOpening = () => {
      const pane = element.querySelector<HTMLElement>('.react-flow__viewport')
      const seen = pane && getComputedStyle(pane).opacity !== '0' && [...pane.querySelectorAll('.react-flow__node')].some((item) => getComputedStyle(item).visibility !== 'hidden')
      if (seen) firstSeen = viewport()
      else requestAnimationFrame(watchOpening)
    }
    requestAnimationFrame(watchOpening)
    root.render(<QueryClientProvider client={client}><Fixture /></QueryClientProvider>)
    await until(() => Boolean(node('report')?.querySelector('p')))
    await until(() => node('brief').offsetHeight < 100, 'A short document kept the tall box reserved for it')
    await until(() => {
      const board = element.getBoundingClientRect()
      const items = view.nodes.map((item) => node(item.id).getBoundingClientRect())
      return zoom() > 0.5 && items.every((item) => item.left >= board.left + 50 && item.bottom <= board.bottom)
    }, 'The opening view did not fit the items at the size of their content')
    await until(() => Boolean(firstSeen), 'The board never showed its items')
    if (firstSeen === 'translate(0px, 0px) scale(1)') throw new Error('The board showed its items before fitting them into view')
    await until(() => Boolean(linkIdentity), 'The external canvas link did not load')
    if (linkIdentity!.referrer || linkIdentity!.request.referer || /jaz|electron/i.test(linkIdentity!.userAgent)
      || linkIdentity!.request['user-agent'] !== linkIdentity!.userAgent) {
      throw new Error('The external canvas link received app identity or referrer metadata: ' + JSON.stringify(linkIdentity))
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
    await until(() => Boolean(node('cad')?.textContent?.includes('Could not open STL')))
    const status = node('cad').querySelector<HTMLElement>('.canvas-viewer-toolbar')!
    if (getComputedStyle(status).opacity === '0') {
      throw new Error('The CAD load error is hidden until the item is hovered or selected')
    }
    await select('report')
    const selection = window.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(node('report').querySelector('p')!)
    selection.removeAllRanges()
    selection.addRange(range)
    for (const type of ['cut', 'copy']) {
      const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: new DataTransfer() })
      node('report').dispatchEvent(event)
      if (event.defaultPrevented) {
        throw new Error(`${type} of selected document text was replaced with a canvas item`)
      }
    }
    selection.removeAllRanges()
    const copied = new DataTransfer()
    const copyItem = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: copied })
    node('report').dispatchEvent(copyItem)
    if (!copyItem.defaultPrevented || JSON.parse(copied.getData('application/x-jaz-canvas')).nodes[0]?.id !== 'report') {
      throw new Error('The canvas item could not be copied after clearing the text selection')
    }
    for (const id of ['report', 'table', 'sticky', 'text', 'artifact']) {
      const before = zoom()
      const r = node(id).getBoundingClientRect()
      await window.smoke.wheel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2), -30, true)
      await until(() => Math.abs(zoom() - before) > 0.001, `Pinch zoom was blocked over ${id}`)
      const next = node(id).getBoundingClientRect()
      await window.smoke.wheel(Math.round(next.x + next.width / 2), Math.round(next.y + next.height / 2), 30, true)
      await until(() => Math.abs(zoom() - before) < 0.001)
    }
    for (const id of ['report', 'table', 'sticky', 'text']) {
      await until(() => fits(id), `${id} content does not fit its card without scrolling`)
    }
    const tableFits = () => {
      const surface = node('report').querySelector<HTMLElement>('.markdown-table')!.getBoundingClientRect()
      const cells = node('report').querySelectorAll('th, td')
      const frame = node('report').getBoundingClientRect()
      return surface.right <= frame.right + 1 && [...cells].every((cell) => cell.getBoundingClientRect().right <= surface.right + 1)
    }
    await until(tableFits, 'Wide Markdown table extends beyond its surface or canvas item')
    await until(() => Boolean(artifactLayout && artifactLayout.bottom <= artifactLayout.height + 1), 'The sandboxed card did not fit')
    await until(() => !element.querySelector('.canvas-busy'))
    await select('artifact')
    await until(() => !element.querySelector('.canvas-busy') && !node('artifact').querySelector('.canvas-shield'))
    const iframe = node('artifact').querySelector('iframe')!
    const frame = iframe.getBoundingClientRect()
    const button = artifactLayout!.button
    const buttonX = frame.x + (button.x + button.width / 2) * frame.width / iframe.clientWidth
    const buttonY = frame.y + (button.y + button.height / 2) * frame.height / iframe.clientHeight
    const hit = document.elementFromPoint(buttonX, buttonY)
    if (hit !== iframe) {
      throw new Error('The card button is covered by ' + hit?.className)
    }
    await drag(buttonX, buttonY, 0, 0)
    try {
      await until(() => Boolean(artifactLayout && artifactLayout.clicks > 0 && artifactLayout.bottom <= artifactLayout.height + 1))
    } catch {
      await window.smoke.capture('canvas-fit-interaction')
      throw new Error('The card failed to fit after interaction: ' + JSON.stringify(artifactLayout))
    }
    const beforeFramePinch = zoom()
    const frameAfter = iframe.getBoundingClientRect()
    await window.smoke.wheel(Math.round(frameAfter.x + frameAfter.width / 2), Math.round(frameAfter.y + frameAfter.height / 2), -30, true)
    await until(() => Math.abs(zoom() - beforeFramePinch) > 0.001, 'Pinch zoom was blocked inside the active sandbox')
    const frameNext = iframe.getBoundingClientRect()
    await window.smoke.wheel(Math.round(frameNext.x + frameNext.width / 2), Math.round(frameNext.y + frameNext.height / 2), 30, true)
    await until(() => Math.abs(zoom() - beforeFramePinch) < 0.001)
    element.querySelector<HTMLButtonElement>('[aria-label="Hand"]')!.click()
    await until(() => Boolean(element.querySelector('.tool-hand')))
    const report = node('report').getBoundingClientRect()
    const beforePan = viewport()
    await drag(report.x + report.width / 2, report.y + report.height / 2, 24, 0)
    await until(() => viewport() !== beforePan, 'The Hand tool could not pan over a document')
    await drag(report.x + report.width / 2 + 24, report.y + report.height / 2, -24, 0)
    element.querySelector<HTMLButtonElement>('[aria-label="Select"]')!.click()
    await until(() => Boolean(element.querySelector('.tool-select')))
    if (node('report').querySelector('.canvas-viewer-toolbar') || node('report').textContent?.includes('MD · report.md')) {
      throw new Error('The Markdown item still has a duplicate filename footer')
    }
    for (const zoomedOut of [false, true]) {
      if (zoomedOut) {
        for (let step = 0; step < 3; step++) {
          element.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!.click()
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
      }
      for (const id of ['report', 'page']) {
        await select(id)
        // A document is resized by its sides alone: its content sets its height.
        const sides = id === 'report'
        for (const corner of sides ? ['left', 'right'] : ['top left', 'top right', 'bottom right', 'bottom left']) {
          const r = node(id).getBoundingClientRect()
          const left = corner.includes('left')
          const top = corner.includes('top')
          const x = left ? r.left - 10 : r.right + 10
          const y = sides ? r.y + r.height / 2 : top ? r.top - 10 : r.bottom + 10
          const saved = view.nodes.find((item) => item.id === id)!
          const width = Number(saved.width)
          const height = Number(saved.height)
          const hit = document.elementFromPoint(x, y)
          if (!hit?.classList.contains('canvas-resize-handle')) {
            await window.smoke.capture('canvas-resize-miss')
            throw new Error(`${id} ${corner} at (${x}, ${y}) hit ${hit?.className}`)
          }
          await drag(x, y, left ? -15 : 15, sides ? 0 : top ? -15 : 15)
          await until(() => {
            const updated = view.nodes.find((item) => item.id === id)!
            return Number(updated.width) > width && (sides ? updated.height === undefined : Number(updated.height) > height)
          }, `${id} ${corner} resize did not save (${width} × ${height}, zoomed out: ${zoomedOut})`)
        }
        const r = node(id).getBoundingClientRect()
        const width = Number(view.nodes.find((item) => item.id === id)!.width)
        await drag(r.right + 8, r.y + r.height / 2, 20, 0)
        await until(() => Number(view.nodes.find((item) => item.id === id)!.width) > width)
      }
    }
    view = { ...applyPatch(view, { nodes: [{ id: 'report', width: 220, height: 170 }, { id: 'artifact', width: 220, height: 160 }] }), version: String(Number(view.version) + 1) }
    await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
    await until(() => node('report').offsetWidth === 220 && node('report').offsetHeight <= 170 && fits('report') && tableFits(), 'The resized document and table did not fit')
    await until(() => Boolean(artifactLayout && artifactLayout.height === 160 && artifactLayout.bottom <= 161), 'The resized sandbox did not fit')
    await select('page')
    const focus = node('page').querySelector<HTMLButtonElement>('.canvas-focus')!
    const r = focus.getBoundingClientRect()
    await drag(r.x + r.width / 2, r.y + r.height / 2, 0, 0)
    await until(() => node('page').querySelector('.canvas-focus')?.textContent === 'Done')
    await window.smoke.key('Escape')
    await until(() => node('page').querySelector('.canvas-focus')?.textContent === 'Focus')
    const label = node('report').querySelector<HTMLElement>('.canvas-item-label')!.getBoundingClientRect()
    const before = Number(view.nodes.find((item) => item.id === 'report')!.x)
    if (!document.elementFromPoint(label.x + label.width / 2, label.y + label.height / 2)?.closest('.canvas-item-label')) {
      throw new Error('Resize targets cover the document title')
    }
    await drag(label.x + label.width / 2, label.y + label.height / 2, 25, 0)
    await until(() => Number(view.nodes.find((item) => item.id === 'report')!.x) > before, 'The document could not be moved by its title')
    for (const id of ['sticky', 'text']) {
      view = { ...applyPatch(view, { nodes: [{ id, text: paragraphs + '\n\nAgent update' }] }), version: String(Number(view.version) + 1) }
      await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
      await until(() => Boolean(node(id).querySelector('.canvas-flash')))
      await until(() => fits(id), 'Updated note content did not fit')
      const frame = node(id).getBoundingClientRect()
      const flash = node(id).querySelector('.canvas-flash')!.getBoundingClientRect()
      if (Math.abs(flash.top - frame.top) > 1 || Math.abs(flash.height - frame.height) > 1) {
        throw new Error('An agent update highlight scrolled out of the note')
      }
    }
    const pane = element.getBoundingClientRect()
    const free = (x: number, y: number) => Boolean(document.elementFromPoint(x, y)?.classList.contains('react-flow__pane'))
    const spot = Array.from({ length: 400 }, (_, i) => ({ x: pane.x + 40 + (i % 20) * 40, y: pane.y + 80 + Math.floor(i / 20) * 30 })).find(({ x, y }) => free(x, y) && free(x + 250, y + 150))!
    element.querySelector<HTMLButtonElement>('[aria-label="Text"]')!.click()
    await until(() => Boolean(element.querySelector('.tool-text')))
    await drag(spot.x, spot.y, 0, 0)
    await until(() => Boolean(document.activeElement?.classList.contains('canvas-text-editor')), 'A new text item did not open for typing')
    for (const key of ['a', 'Enter', 'b', 'Enter', 'c', 'Escape']) {
      await window.smoke.key(key)
    }
    await until(() => {
      const typed = view.nodes.find((item) => item.text === 'a\n\nb\n\nc')
      return Boolean(typed) && node(typed!.id)?.querySelector<HTMLElement>('.canvas-fit-content')?.style.transform === 'scale(1)'
    }, 'Typed lines were not kept as paragraphs at full size')
    await window.smoke.capture('canvas')
    // Dragging an unbounded flowing item must not stamp a height cap onto it.
    const typedItem = view.nodes.find((item) => item.text === 'a\n\nb\n\nc')!
    const typedRect = node(typedItem.id).getBoundingClientRect()
    const typedX = Number(typedItem.x)
    await drag(typedRect.x + typedRect.width / 2, typedRect.y + typedRect.height / 2, 24, 0)
    await until(() => Number(view.nodes.find((item) => item.id === typedItem.id)?.x) > typedX, 'Typed item did not move on drag')
    if (view.nodes.find((item) => item.id === typedItem.id)?.height !== undefined) {
      throw new Error('Dragging a flowing text item stamped a fixed height cap onto it')
    }

    // Shortening a wide scaled Markdown card must recover to scale(1) instead of collapsing to 0px.
    const wideTable = '| C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| Alpha-Long-Value | Beta-Long-Value | Gamma-Long-Value | Delta-Long-Value | Epsilon-Long-Value | Zeta-Long-Value | Eta-Long-Value | Theta-Long-Value |\n\n' + paragraphs
    client.setQueryData([...keys.sessionFile(sessionId, 'brief.md'), '2'], { content: wideTable })
    view = { ...view, version: String(Number(view.version) + 1), files: { ...view.files, brief: { path: 'brief.md', version: '2' } } }
    await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
    await until(() => {
      const content = node('brief').querySelector<HTMLElement>('.canvas-fit-content')
      return Boolean(content) && new DOMMatrix(getComputedStyle(content!).transform).a < 0.8
    }, 'Wide document did not scale down before shorten regression check')
    client.setQueryData([...keys.sessionFile(sessionId, 'brief.md'), '3'], { content: 'Short again.' })
    view = { ...view, version: String(Number(view.version) + 1), files: { ...view.files, brief: { path: 'brief.md', version: '3' } } }
    await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
    await until(() => {
      const box = node('brief').querySelector<HTMLElement>('.canvas-fit')
      const content = node('brief').querySelector<HTMLElement>('.canvas-fit-content')
      return Boolean(box && content) && box!.clientHeight > 10 && Math.abs(new DOMMatrix(getComputedStyle(content!).transform).a - 1) < 0.01
    }, 'Shortening a wide flowing document left FitContent collapsed or shrunk')

    // Replacing a 1-row wide Markdown table with a 1-row narrow table (identical height) must still un-pin width and recover to scale(1).
    const oneRowWideTable = '| C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| Alpha-Long-Value | Beta-Long-Value | Gamma-Long-Value | Delta-Long-Value | Epsilon-Long-Value | Zeta-Long-Value | Eta-Long-Value | Theta-Long-Value |'
    client.setQueryData([...keys.sessionFile(sessionId, 'brief.md'), '3b'], { content: oneRowWideTable })
    view = { ...view, version: String(Number(view.version) + 1), files: { ...view.files, brief: { path: 'brief.md', version: '3b' } } }
    await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
    await until(() => {
      const content = node('brief').querySelector<HTMLElement>('.canvas-fit-content')
      return Boolean(content) && new DOMMatrix(getComputedStyle(content!).transform).a < 0.85
    }, 'Single-row wide table did not scale down')
    client.setQueryData([...keys.sessionFile(sessionId, 'brief.md'), '3c'], { content: '| C1 | C2 |\n| --- | --- |\n| Ok | Done |' })
    view = { ...view, version: String(Number(view.version) + 1), files: { ...view.files, brief: { path: 'brief.md', version: '3c' } } }
    await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
    await until(() => {
      const content = node('brief').querySelector<HTMLElement>('.canvas-fit-content')
      return Boolean(content) && Math.abs(new DOMMatrix(getComputedStyle(content!).transform).a - 1) < 0.01
    }, 'Replacing a single-row wide table with a narrow table left FitContent stuck scaled down')

    // A Markdown card must render jaz-artifact fences as live sandboxed widgets and jaz-map as figures, with pinch zoom forwarded over the embedded iframe.
    const svgDiagram = '<svg viewBox="0 0 720 225" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="700" height="205" rx="8" fill="none" stroke="currentColor"/><text x="360" y="118" text-anchor="middle" fill="currentColor">Measurement Plan</text></svg>'
    const mapFence = '{"title":"Clinics","places":[{"name":"Clinic A","latitude":51.5,"longitude":-0.1}]}'
    client.setQueryData([...keys.sessionFile(sessionId, 'brief.md'), '4'], { content: `### Plan\n\n\`\`\`jaz-artifact Measurement Plan\n${svgDiagram}\n\`\`\`\n\n\`\`\`jaz-map\n${mapFence}\n\`\`\`` })
    view = { ...applyPatch(view, { nodes: [{ id: 'brief', width: 720, height: null }] }), version: String(Number(view.version) + 1), files: { ...view.files, brief: { path: 'brief.md', version: '4' } } }
    await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
    await until(() => {
      const card = node('brief')
      const embedded = card.querySelector<HTMLIFrameElement>('iframe')
      return Boolean(embedded && embedded.clientHeight >= 180 && !card.querySelector('pre') && card.querySelector('figure'))
    }, 'Canvas Markdown card did not render jaz-artifact as a live widget iframe and jaz-map as a figure')
    const embeddedFrame = node('brief').querySelector<HTMLIFrameElement>('iframe')!
    const beforeEmbeddedPinch = zoom()
    const embeddedRect = embeddedFrame.getBoundingClientRect()
    await window.smoke.wheel(Math.round(embeddedRect.x + embeddedRect.width / 2), Math.round(embeddedRect.y + embeddedRect.height / 2), -30, true)
    await until(() => Math.abs(zoom() - beforeEmbeddedPinch) > 0.001, 'Pinch zoom was blocked over a jaz-artifact iframe inside a Canvas Markdown card')
    const embeddedNext = embeddedFrame.getBoundingClientRect()
    await window.smoke.wheel(Math.round(embeddedNext.x + embeddedNext.width / 2), Math.round(embeddedNext.y + embeddedNext.height / 2), 30, true)
    await until(() => Math.abs(zoom() - beforeEmbeddedPinch) < 0.001)

    // A height:100% component iframe whose content collapses via body class + CSSOM must auto-recover to scale 1 without parent resize.
    let cssomScale = 0
    const onCssom = (event: MessageEvent) => {
      if (event.data?.type === 'fixture:cssom') {
        cssomScale = event.data.scale
      }
    }
    window.addEventListener('message', onCssom)
    try {
      client.setQueryData([...keys.sessionFile(sessionId, 'card.html'), '2'], {
        content: `<!doctype html><html><head><style id="dyn">html,body,#root{height:100%;margin:0}.tall{height:2400px}body.done .tall{height:120px}</style></head><body><div id="root"><div class="tall"><p>Settled text</p></div></div><script>
          setTimeout(() => {
            document.body.classList.add('done')
            const sheet = document.getElementById('dyn').sheet
            sheet.insertRule('.tall{padding:8px}', sheet.cssRules.length)
            requestAnimationFrame(() => requestAnimationFrame(() => {
              parent.postMessage({ type: 'fixture:cssom', scale: new DOMMatrix(getComputedStyle(document.body).transform).a }, '*')
            }))
          }, 120)
        </script></body></html>`,
      })
      view = { ...applyPatch(view, { nodes: [{ id: 'artifact', width: 420, height: 260 }] }), version: String(Number(view.version) + 1), files: { ...view.files, artifact: { path: 'card.html', version: '2' } } }
      await client.invalidateQueries({ queryKey: keys.sessionCanvas(sessionId) })
      await until(() => Math.abs(cssomScale - 1) < 0.01, `Component iframe stayed scaled (${cssomScale}) after CSSOM/body class settlement`)
    } finally {
      window.removeEventListener('message', onCssom)
    }

    // Opening a Canvas in a narrow animating container (such as the side panel) must refit when the container expands.
    const narrow = document.createElement('div')
    narrow.style.cssText = 'position:fixed;top:0;right:0;width:24px;height:640px;z-index:2;background:var(--color-bg)'
    document.body.append(narrow)
    const narrowRoot = createRoot(narrow)
    try {
      narrowRoot.render(<QueryClientProvider client={client}><Fixture /></QueryClientProvider>)
      await until(() => Boolean(narrow.querySelector('.react-flow__node[data-id="report"]')), 'Narrow canvas did not mount')
      await new Promise((resolve) => setTimeout(resolve, 100))
      const narrowZoom = () => {
        const paneTransform = narrow.querySelector<HTMLElement>('.react-flow__viewport')?.style.transform ?? ''
        const match = paneTransform.match(/scale\(([^)]+)\)/)
        return match ? Number(match[1]) : 0
      }
      const beforeExpand = narrowZoom()
      narrow.style.width = '760px'
      await until(() => narrowZoom() > Math.max(0.2, beforeExpand * 2), `Canvas opened in a narrow container stayed at zoom ${narrowZoom()} (before: ${beforeExpand}) after expanding`)
    } finally {
      narrowRoot.unmount()
      narrow.remove()
    }

    root.render(<QueryClientProvider client={client}><Fixture inset={360} /></QueryClientProvider>)
    await until(() => element.querySelector<HTMLElement>('.canvas')!.style.getPropertyValue('--canvas-inset') === '360px')
    element.querySelector<HTMLButtonElement>('button[title="Fit everything"]')!.click()
    await until(() => Math.min(...view.nodes.map((item) => node(item.id).getBoundingClientRect().left)) >= element.getBoundingClientRect().left + 360, 'Fit placed items under the chat')

    await exerciseCanvasRegressions(drag)
  } finally {
    window.removeEventListener('message', onArtifactMessage)
    root.unmount()
    client.clear()
    element.remove()
    window.fetch = originalFetch
  }
}

async function exerciseCanvasRegressions(drag: (x: number, y: number, dx: number, dy: number) => Promise<void>): Promise<void> {
  const sessionId = 'canvas-p2-regressions'
  const svgData = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="950" height="460"><rect width="950" height="460" fill="#f9a8d4"/></svg>')
  const responsiveWidget = '~~~jaz-artifact Metrics\n<style>main{display:grid;gap:12px}section{height:176px;background:#ddd}@media(min-width:600px){main{grid-template-columns:1fr 1fr}}</style><main><section>Revenue</section><section>Costs</section></main>\n~~~'
  const linkCard = `<!doctype html><html><body style="margin:0"><button id="open-ext" style="display:block;width:100vw;height:100vh">Open</button><script>
    openLink('https://example.com/unprompted')
    document.getElementById('open-ext').onclick = () => openLink('https://example.com/clicked')
  </script></body></html>`
  const longNote = 'The rain in Spain falls mainly on the plain. '.repeat(14)
  let view: CanvasView = {
    version: '1', dir: '/fixture', edges: [], components: {},
    nodes: [
      { id: 'resp', type: 'file', file: 'resp.md', x: 0, y: 0, width: 420, height: 250 },
      { id: 'placed', type: 'text', text: 'Summary below widget.', x: 0, y: 380, width: 420, height: 120, place: { below: 'resp', gap: 20 } },
      { id: 'img120', type: 'file', file: 'img120.md', x: 500, y: 0, width: 320, height: 120 },
      { id: 'img155', type: 'file', file: 'img155.md', x: 500, y: 180, width: 320, height: 155 },
      { id: 'noteA', type: 'text', text: longNote, color: '3', x: 900, y: 0, width: 320, height: 210 },
      { id: 'noteB', type: 'text', text: longNote, color: '3', x: 1260, y: 0, width: 320, height: 210 },
      { id: 'noteC', type: 'text', text: longNote, color: '3', x: 1620, y: 0, width: 320, height: 210 },
      { id: 'sandbox', type: 'file', file: 'link.html', x: 900, y: 280, width: 260, height: 140 },
    ],
    files: {
      resp: { path: 'resp.md', version: '1' },
      img120: { path: 'img120.md', version: '1' },
      img155: { path: 'img155.md', version: '1' },
      sandbox: { path: 'link.html', version: '1' },
    },
  }
  const snapshot = () => ({ version: view.version, dir: view.dir, pages: [{ id: 'page-1', name: 'Page 1', nodes: view.nodes, edges: view.edges, files: view.files, components: view.components }] })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(keys.sessionCanvas(sessionId), snapshot())
  client.setQueryData([...keys.sessionFile(sessionId, 'resp.md'), '1'], { content: responsiveWidget })
  client.setQueryData([...keys.sessionFile(sessionId, 'img120.md'), '1'], { content: `![sample](${svgData})\n\nConclusion.` })
  client.setQueryData([...keys.sessionFile(sessionId, 'img155.md'), '1'], { content: `![sample](${svgData})\n\nConclusion.` })
  client.setQueryData([...keys.sessionFile(sessionId, 'link.html'), '1'], { content: linkCard })

  let placementPatches = 0
  let layoutWrites = 0
  const openedLinks: string[] = []
  const originalFetch = window.fetch
  const originalOpen = window.open
  window.open = ((url?: string | URL) => {
    openedLinks.push(String(url ?? ''))
    return null
  }) as typeof window.open
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.href)
    if (url.pathname === `/v1/sessions/${sessionId}/canvas/layout`) {
      layoutWrites += 1
      return new Response(null, { status: 204 })
    }
    if (url.pathname === `/v1/sessions/${sessionId}/canvas`) {
      if (init?.method === 'PATCH') {
        const change = JSON.parse(String(init.body))
        if (change.nodes?.some((item: { id?: string; place?: unknown }) => item.id === 'placed' && item.place === null)) {
          placementPatches += 1
        }
        view = { ...applyPatch(view, change), version: String(Number(view.version) + 1) }
        return Response.json({ version: view.version })
      }
      return Response.json(snapshot())
    }
    return originalFetch(input, init)
  }

  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;inset:0;z-index:3;background:var(--color-bg)'
  document.body.append(host)
  const root = createRoot(host)
  const node = (id: string) => host.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!
  const until = async (check: () => boolean, message: string) => {
    const deadline = Date.now() + 4000
    while (!check()) {
      if (Date.now() > deadline) throw new Error('Canvas P2 regression: ' + message)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  function BoardFixture({ item, working = false }: { item?: string; working?: boolean }) {
    const { bindSelection, onSelect, onPage } = useCanvasContexts({ contexts: [], removeContext: () => {}, replaceContexts: () => {} })
    return <ThreadCanvas sessionId={sessionId} page="page-1" item={item} navigationKey={`p2-${item ?? ''}`} inset={0} working={working} bindSelection={bindSelection} onSelect={onSelect} onPage={onPage} onPrompt={() => {}} />
  }
  try {
    root.render(<QueryClientProvider client={client}><BoardFixture /></QueryClientProvider>)

    // P2-1: responsive jaz-artifact widget in 420x250 card stays locked to card width, does not oscillate, and lets placement + layout save run.
    await until(() => placementPatches >= 1 && layoutWrites >= 1, `responsive widget prevented automatic placement (${placementPatches}) or layout write (${layoutWrites})`)
    const respFrame = node('resp').querySelector<HTMLIFrameElement>('iframe')!
    if (respFrame.clientWidth >= 600) {
      throw new Error(`Canvas P2 regression: responsive widget iframe widened to ${respFrame.clientWidth}px`)
    }
    const respContent = node('resp').querySelector<HTMLElement>('.canvas-fit-content')!
    const snapshotState = () => `${respFrame.clientWidth}:${respFrame.clientHeight}:${respContent.style.transform}`
    const stableBefore = snapshotState()
    for (let tick = 0; tick < 12; tick++) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      if (snapshotState() !== stableBefore) {
        throw new Error(`Canvas P2 regression: responsive widget oscillated (${stableBefore} -> ${snapshotState()})`)
      }
    }

    // P2-2: aspect-coupled SVG + caption at 120px and 155px keeps captions visible inside .canvas-fit.
    for (const id of ['img120', 'img155']) {
      await until(() => (node(id).querySelector<HTMLImageElement>('img')?.naturalWidth ?? 0) === 950, `${id} SVG image did not load`)
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const box = node(id).querySelector<HTMLElement>('.canvas-fit')!.getBoundingClientRect()
      const caption = [...node(id).querySelectorAll('p')].at(-1)!
      const range = document.createRange()
      range.selectNodeContents(caption)
      const textRect = range.getBoundingClientRect()
      const visibleHeight = Math.max(0, Math.min(textRect.bottom, box.bottom) - Math.max(textRect.top, box.top))
      if (visibleHeight <= 0) {
        throw new Error(`Canvas P2 regression: ${id} caption clipped (box=${Math.round(box.top)}..${Math.round(box.bottom)}, text=${Math.round(textRect.top)}..${Math.round(textRect.bottom)})`)
      }
    }

    // P2-5: SandboxFrame blocks unprompted jaz:artifact-link on load, allows user-activated click.
    await until(() => Boolean(node('sandbox').querySelector('iframe')), 'SandboxFrame did not mount')
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (openedLinks.includes('https://example.com/unprompted')) {
      throw new Error('Canvas P2 regression: SandboxFrame opened an unactivated jaz:artifact-link')
    }
    const sandboxRect = node('sandbox').getBoundingClientRect()
    await drag(sandboxRect.x + sandboxRect.width / 2, sandboxRect.y + sandboxRect.height / 2, 0, 0)
    await until(() => !host.querySelector('.canvas-busy') && node('sandbox').classList.contains('selected') && !node('sandbox').querySelector('.canvas-shield'), 'SandboxFrame did not unshield on select')
    const sandboxIframe = node('sandbox').querySelector<HTMLIFrameElement>('iframe')!
    const sandboxFrame = sandboxIframe.getBoundingClientRect()
    await drag(sandboxFrame.x + sandboxFrame.width / 2, sandboxFrame.y + sandboxFrame.height / 2, 0, 0)
    await until(() => openedLinks.includes('https://example.com/clicked'), `SandboxFrame did not open a user-activated link (${JSON.stringify({ openedLinks, active: document.activeElement?.tagName, hit: document.elementFromPoint(sandboxFrame.x + sandboxFrame.width / 2, sandboxFrame.y + sandboxFrame.height / 2)?.tagName })})`)

    // P2-3: switching selection between scaled sticky notes does not re-mutate .canvas-fit-content styles on unchanged notes.
    await until(() => {
      const t = node('noteA').querySelector<HTMLElement>('.canvas-fit-content')?.style.transform ?? ''
      return t.startsWith('scale(') && t !== 'scale(1)'
    }, 'Sticky notes did not scale down before selection check')
    let fitMutations = 0
    const fitObserver = new MutationObserver((records) => {
      fitMutations += records.filter((record) => (record.target as HTMLElement).classList?.contains('canvas-fit-content')).length
    })
    fitObserver.observe(host, { attributes: true, subtree: true, attributeFilter: ['style'] })
    try {
      for (const id of ['noteA', 'noteB', 'noteA']) {
        const r = node(id).getBoundingClientRect()
        await drag(r.x + r.width / 2, r.y + r.height / 2, 0, 0)
        await until(() => node(id).classList.contains('selected'), `${id} did not select`)
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      }
    } finally {
      fitObserver.disconnect()
    }
    if (fitMutations > 0) {
      throw new Error(`Canvas P2 regression: selecting sticky notes triggered ${fitMutations} FitContent style mutations`)
    }

    // P2-4: targetItem jump before touching board disarms settling so subsequent parent re-render / working flip keeps item centered at zoom 1.
    const jumpHost = document.createElement('div')
    jumpHost.style.cssText = 'position:fixed;inset:0;z-index:4;background:var(--color-bg)'
    document.body.append(jumpHost)
    const jumpRoot = createRoot(jumpHost)
    const jumpSession = 'canvas-p2-jump'
    const jumpView: CanvasView = {
      version: '1', dir: '/fixture', edges: [], files: {}, components: {},
      nodes: [
        { id: 'left', type: 'text', text: 'Left item', x: 0, y: 0, width: 380, height: 260 },
        { id: 'right', type: 'text', text: 'Right item', x: 2200, y: 0, width: 380, height: 260 },
      ],
    }
    const jumpClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    jumpClient.setQueryData(keys.sessionCanvas(jumpSession), { version: '1', dir: '/fixture', pages: [{ id: 'page-1', name: 'Page 1', ...jumpView }] })
    const prevFetch = window.fetch
    window.fetch = async (input, init) => {
      const url = new URL(String(input), location.href)
      if (url.pathname === `/v1/sessions/${jumpSession}/canvas`) {
        return Response.json({ version: '1', dir: '/fixture', pages: [{ id: 'page-1', name: 'Page 1', ...jumpView }] })
      }
      if (url.pathname === `/v1/sessions/${jumpSession}/canvas/layout`) {
        return new Response(null, { status: 204 })
      }
      return prevFetch(input, init)
    }
    function JumpFixture({ item, working }: { item?: string; working: boolean }) {
      const { bindSelection, onSelect, onPage } = useCanvasContexts({ contexts: [], removeContext: () => {}, replaceContexts: () => {} })
      return <ThreadCanvas sessionId={jumpSession} page="page-1" item={item} navigationKey={`jump-${item ?? ''}`} inset={0} working={working} bindSelection={bindSelection} onSelect={onSelect} onPage={onPage} onPrompt={() => {}} />
    }
    const jumpZoom = () => Number((jumpHost.querySelector<HTMLElement>('.react-flow__viewport')?.style.transform ?? '').match(/scale\(([^)]+)\)/)?.[1] ?? 0)
    try {
      jumpRoot.render(<QueryClientProvider client={jumpClient}><JumpFixture working={false} /></QueryClientProvider>)
      await until(() => jumpZoom() > 0.1 && jumpZoom() < 0.7, 'Jump fixture did not finish initial full-board fit')
      jumpRoot.render(<QueryClientProvider client={jumpClient}><JumpFixture item="right" working={false} /></QueryClientProvider>)
      await until(() => jumpZoom() > 0.95 && Boolean(jumpHost.querySelector('.react-flow__node[data-id="right"].selected')), 'targetItem jump did not center right item at zoom 1')
      jumpRoot.render(<QueryClientProvider client={jumpClient}><JumpFixture item="right" working={true} /></QueryClientProvider>)
      await new Promise((resolve) => setTimeout(resolve, 450))
      jumpRoot.render(<QueryClientProvider client={jumpClient}><JumpFixture item="right" working={false} /></QueryClientProvider>)
      await new Promise((resolve) => setTimeout(resolve, 450))
      if (jumpZoom() < 0.95) {
        throw new Error(`Canvas P2 regression: canvas zoomed away from jumped item after working toggle (zoom=${jumpZoom().toFixed(3)})`)
      }
    } finally {
      window.fetch = prevFetch
      jumpRoot.unmount()
      jumpClient.clear()
      jumpHost.remove()
    }
  } finally {
    window.open = originalOpen
    window.fetch = originalFetch
    root.unmount()
    client.clear()
    host.remove()
  }
}
