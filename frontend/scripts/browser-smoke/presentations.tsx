import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MessageAttachments } from '@/components/session/MessageAttachments'
import { apiBaseUrl, setApiBaseUrl } from '@/lib/api/client'
import { FileReaderLinkProvider } from '@/lib/fileLinks'
import { preparedSendMessage, type SendMessageHandler } from '@/lib/sendMessage'
import type { FileReference } from '@shared/fileReader'
import { LOCAL_BACKEND_URL } from '@shared/localBackend'
import { openTabMenu, ReaderTab } from './reader-tab'

function CloudAttachment() {
  const [file, open] = useState<FileReference | null>(null)
  if (file) return <ReaderTab sessionId="thread" cloudRunId="run" fileRef={file} visible onOpenFile={open} onClose={() => open(null)} />
  return <FileReaderLinkProvider sessionId="thread" cloudRunId="run" onOpen={open}>
    <MessageAttachments attachments={[{ id: 'original', name: 'Board deck.pptx', uri: '/v1/runs/run/files/Board%20deck.pptx' }]} />
  </FileReaderLinkProvider>
}

export async function exercisePresentations() {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;inset:0;background:var(--color-bg);z-index:9999'
  document.body.append(host)
  const root = createRoot(host)
  const client = new QueryClient()
  const previousBackend = apiBaseUrl()
  setApiBaseUrl(LOCAL_BACKEND_URL)
  const until = async (message: string, check: () => unknown) => {
    const deadline = performance.now() + 10000
    while (!check()) {
      if (performance.now() > deadline) throw new Error(message + ' — ' + host.innerText.slice(0, 300))
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  const menuItem = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')).find(element => element.textContent === text)
  const slide = () => host.querySelector<HTMLElement>('[aria-label="Slide 2 of 3"]')
  const current = () => host.querySelector('nav[aria-label="Slides"] [aria-current="page"]')?.getAttribute('aria-label')
  const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-pressed]')!
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
  const theme = (dark: boolean) => document.documentElement.classList.toggle('dark', dark)
  const wasDark = document.documentElement.classList.contains('dark')
  const requestFullscreen = Element.prototype.requestFullscreen
  const fullscreen: Element[] = []
  Element.prototype.requestFullscreen = function () {
    fullscreen.push(this)
    return Promise.resolve()
  }
  const sent: string[] = []
  const send: SendMessageHandler = (text, options) => {
    const [context] = preparedSendMessage(options).contexts
    if (context?.type !== 'selection') throw new Error('Expected a slide selection')
    sent.push(text, context.text)
  }
  const render = (onSend?: SendMessageHandler, page?: number) => root.render(<StrictMode>
    <QueryClientProvider client={client}>
      <ReaderTab sessionId="tabs" fileRef={{ path: 'yield.pptx', location: page ? { page } : undefined }} visible working onSend={onSend} onOpenFile={() => {}} onClose={() => {}} />
    </QueryClientProvider>
  </StrictMode>)
  try {
    theme(false)
    root.render(<QueryClientProvider client={client}><CloudAttachment /></QueryClientProvider>)
    await until('No Cloud presentation card', () => button('Open Board deck.pptx'))
    button('Open Board deck.pptx')!.click()
    await until('Cloud attachment did not open', () => button('Slide 2') || host.querySelector('[role="alert"]'))
    if (!button('Slide 2')) throw new Error(host.innerText)
    button('Slide 2')!.click()
    await until('Wrong Cloud attachment', () => slide()?.textContent?.includes('Monthly yield') && slide()?.querySelector('canvas'))
    render(send, 2)
    await until('No local presentation thumbnails', () => toggle() && button('Slide 2')?.textContent?.includes('Monthly yield'))
    await until('No chart on linked slide', () => slide()?.querySelector('canvas'))
    await window.smoke.capture('presentation')
    if (host.querySelector('form')) throw new Error('The presentation tab repeats its path in a second bar')
    const tabMenu = await openTabMenu(host)
    if (tabMenu.textContent !== 'Copy pathDownload fileClose') throw new Error('Wrong presentation tab menu: ' + tabMenu.textContent)
    await window.smoke.key('Escape')
    await until('The tab menu did not close', () => !document.querySelector('[role="menu"][aria-label="Tab actions"]'))
    button('Slide 1')!.click()
    await until('Thumbnail did not navigate', () => current() === 'Slide 1')
    render(send, 2)
    await until('Reopening the same slide link did not navigate', () => slide()?.querySelector('canvas'))
    const caption = () => Array.from(slide()!.querySelectorAll('span')).find((el) => el.textContent === 'Monthly yield')!
    const hoverCaption = async (offset: number) => {
      const box = caption().getBoundingClientRect()
      const x = box.left + offset
      const y = box.top + box.height / 2
      await window.smoke.pointer('mouseMove', x, y)
      return { x, y }
    }
    toggle().click()
    await hoverCaption(5)
    await new Promise(requestAnimationFrame)
    if (button('Ask for changes')) throw new Error('Change requests stayed on after turning them off')
    toggle().click()
    const start = await hoverCaption(6)
    await until('No element action', () => button('Ask for changes'))
    await settle()
    await window.smoke.capture('presentation-hover')
    const action = button('Ask for changes')!.getBoundingClientRect()
    const shape = caption().closest('[data-pptx-target]')!.getBoundingClientRect()
    const x = action.left + action.width / 2
    const y = action.top + action.height / 2
    const centre = shape.left + shape.width / 2
    if (Math.abs(x - centre) > 2) throw new Error(`Element action is not centred on the shape (${x} vs ${centre})`)
    for (let step = 1; step <= 12; step++) {
      await window.smoke.pointer('mouseMove', start.x + (x - start.x) * step / 12, start.y + (y - start.y) * step / 12)
      await new Promise(requestAnimationFrame)
    }
    await window.smoke.pointer('mouseDown', x, y)
    await window.smoke.pointer('mouseUp', x, y)
    await until('No inline change request', () => host.querySelector('input[placeholder="Describe your changes…"]'))
    await settle()
    await window.smoke.capture('presentation-edit')
    for (const key of 'shorten') await window.smoke.key(key)
    await window.smoke.key('Enter')
    await until('No slide message', () => sent.length)
    if (sent.length !== 2 || sent[0] !== 'shorten' || !['yield.pptx', 'Slide 2', 'ppt/slides/slide3.xml', 'shape #42 “Subtitle”', 'Monthly yield'].every(value => sent[1].includes(value))) {
      throw new Error('Wrong slide or grouped shape in message: ' + JSON.stringify(sent))
    }
    Array.from(host.querySelectorAll('button')).find(element => element.textContent === 'Speaker notes')!.click()
    const notes = () => host.querySelector('section[aria-label="Speaker notes"] p')?.textContent
    const speakerNotes = 'Lead with the monthly trend.\nPause on the peak before moving on.'
    await until('Speaker notes did not open', () => notes())
    if (notes() !== speakerNotes) throw new Error('Wrong speaker notes: ' + notes())
    await until('Slide did not finish resizing for speaker notes', () => !slide()!.parentElement!.getAnimations().length)
    const original = slide()!.getBoundingClientRect().width
    button('Zoom')!.click()
    await until('No zoom menu', () => menuItem('200%'))
    menuItem('200%')!.click()
    await until('Zoom did not change the slide', () => slide()!.getBoundingClientRect().width > original)
    const updated = await fetch('/slides-fixture', { method: 'POST' })
    if (!updated.ok) throw new Error('Could not update deck')
    await until('Lost current slide or failed to reload', () => slide()?.textContent?.includes('Revised monthly yield'))
    if (notes() !== speakerNotes) throw new Error('A broken notes part on another slide hid these notes: ' + notes())
    if (slide()!.getBoundingClientRect().width <= original) throw new Error('Zoom reset after reload')
    if (performance.getEntriesByType('resource').some(entry => entry.name.includes('example.invalid/remote.png'))) throw new Error('External picture requested')
    button('Zoom')!.click()
    await until('No zoom menu', () => menuItem('Fit'))
    menuItem('Fit')!.click()
    await until('Fit did not restore the slide', () => Math.abs(slide()!.getBoundingClientRect().width - original) < 1)
    const fitted = slide()!.getBoundingClientRect()
    if (Math.abs(fitted.width / fitted.height - 16 / 9) > 0.01) throw new Error('Slide lost its aspect ratio')
    host.style.zIndex = '50'
    button('Present')!.click()
    const show = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Slideshow"]')
    await until('No slideshow', () => show()?.querySelector('canvas'))
    if (!fullscreen.includes(show()!)) throw new Error('Slideshow did not ask for full screen')
    await settle()
    await window.smoke.capture('presentation-present')
    await window.smoke.key('Right')
    await until('Slideshow did not advance', () => show()?.textContent?.includes('Slide 3 of 3'))
    await window.smoke.key('Escape')
    await until('Slideshow did not close', () => !show())
    host.style.zIndex = '9999'
    if (current() !== 'Slide 3') throw new Error('Viewer did not keep the presented slide')
    theme(true)
    const last = host.querySelector<HTMLElement>('[aria-label="Slide 3 of 3"]')!
    const lastBox = last.getBoundingClientRect()
    await window.smoke.pointer('mouseMove', lastBox.left + lastBox.width / 2, lastBox.top + lastBox.height / 2)
    await until('No action on the last slide', () => button('Ask for changes'))
    await settle()
    await window.smoke.capture('presentation-dark')
    button('Hide slides')!.click()
    await until('Slide list stayed open', () => !host.querySelector('nav[aria-label="Slides"]') && button('Show slides')?.textContent === '3 / 3')
    button('Show slides')!.click()
    await until('Slide list did not reopen', () => current() === 'Slide 3')
    host.style.width = '360px'
    await until('Last slide did not resize', () => last.clientWidth > 0 && last.clientWidth < 360)
    const rect = last.getBoundingClientRect()
    await window.smoke.pointer('mouseMove', rect.left + 5, rect.top + 5)
    await until('No slide action on the background', () => button('Ask for changes'))
    render(undefined)
    await until('Read-only slide control remained', () => !button('Ask for changes'))
    await window.smoke.pointer('mouseMove', rect.left + rect.width / 2, rect.top + rect.height / 2)
    await new Promise(requestAnimationFrame)
    if (button('Ask for changes')) throw new Error('Read-only hover allowed a change request')
    await window.smoke.capture('presentation-narrow')
    if (host.scrollWidth > host.clientWidth) throw new Error('Presentation exceeds narrow panel')
  } finally {
    Element.prototype.requestFullscreen = requestFullscreen
    theme(wasDark)
    root.unmount()
    host.remove()
    client.clear()
    setApiBaseUrl(previousBackend)
  }
}
