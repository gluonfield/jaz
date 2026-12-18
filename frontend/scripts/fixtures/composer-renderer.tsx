import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { NewSessionHome } from '@/components/home/NewSessionHome'
import { Composer, ComposerCard } from '@/components/session/Composer'
import { Button } from '@/components/ui/Button'
import { ToastProvider } from '@/components/ui/toast'
import type { Attachment } from '@/lib/api/types'
import { setAppearance } from '@/lib/appearance'

// The composer where people write: a thread, a bot's chat, one holding a
// quoted selection, a thread on a phone, and New task with its setup and
// model controls.
const sent: string[] = []
const send = (surface: string) => async (text: string) => {
  sent.push(`${surface}:${text}`)
}
const QUOTE = 'Keep the thin bar'
const upload = async (file: File): Promise<Attachment> => ({ id: file.name, name: file.name, mime_type: file.type, size: file.size })

createRoot(document.body).render(
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <main className="flex flex-col items-start gap-6 bg-bg p-6 text-ink">
        <section id="thread" className="w-[720px]">
          <Composer streaming={false} planAvailable goalControlVisible goalAvailable draftStorageKey="thread" onSend={send('thread')} />
        </section>
        <section id="bot" className="w-[720px]">
          <ComposerCard streaming={false} chat placeholder="Message Crew" clearTiming="immediate" draftStorageKey="bot" draftStorage="local" onSend={send('bot')} onUploadAttachment={upload} />
        </section>
        <section id="quote" className="w-[720px]">
          <ComposerCard streaming={false} draftStorageKey="quote" contexts={[{ id: 'q1', type: 'selection', text: QUOTE }]} onSend={send('quote')} />
        </section>
        <section id="phone" className="w-[360px]">
          <Composer streaming={false} planAvailable goalControlVisible draftStorageKey="phone" onSend={send('phone')} />
        </section>
        <section id="home" className="h-[640px] w-[900px]">
          <NewSessionHome
            creating={false}
            model={<Button size="sm">GPT-6.3 Astra</Button>}
            setup={<Button size="sm">jaz</Button>}
            draftStorageKey="home"
            onSend={send('home')}
          />
        </section>
      </main>
    </ToastProvider>
  </QueryClientProvider>,
)

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

function rect(element: Element | null | undefined) {
  if (!element) return null
  const { top, left, right, bottom, width, height } = element.getBoundingClientRect()
  return { top, left, right, bottom, width, height }
}

// The composer's card: the first box around its draft with corners and a fill.
function card(surface: string) {
  let element = document.querySelector(`#${surface} textarea`)?.parentElement
  while (element) {
    const style = getComputedStyle(element)
    if (parseFloat(style.borderTopLeftRadius) > 0 && style.backgroundColor !== 'rgba(0, 0, 0, 0)') return element
    element = element.parentElement
  }
  return null
}

function find(surface: string, label: string) {
  return document.querySelector(`#${surface} [aria-label="${label}"]`)
}

// Where everything a person sees sits, measured from the card's edges, and
// where the card sits in its surface.
function layout(surface: string) {
  const box = card(surface)
  const frameBox = rect(box)
  if (!box || !frameBox) return null
  const style = getComputedStyle(box)
  const relative = (element: Element | null | undefined) => {
    const r = rect(element)
    return r && { top: r.top - frameBox.top, left: r.left - frameBox.left, right: frameBox.right - r.right, bottom: frameBox.bottom - r.bottom, width: r.width, height: r.height, middle: r.top + r.height / 2 - frameBox.top }
  }
  const tile = document.querySelector(`#${surface} img`)
  return {
    top: frameBox.top - document.getElementById(surface)!.getBoundingClientRect().top,
    width: frameBox.width,
    height: frameBox.height,
    radius: parseFloat(style.borderTopLeftRadius),
    // The outline is drawn by the card or the frame around it.
    shadow: [box, box.parentElement!].map((element) => getComputedStyle(element).boxShadow).find((shadow) => shadow !== 'none') ?? 'none',
    plus: relative(find(surface, 'Composer options') ?? find(surface, 'Attach files')),
    menu: (find(surface, 'Composer options') ?? find(surface, 'Attach files'))?.getAttribute('aria-haspopup') ?? null,
    draft: relative(document.querySelector(`#${surface} textarea`)),
    send: relative(find(surface, 'Send message')),
    model: relative([...document.querySelectorAll(`#${surface} button`)].find((button) => button.textContent === 'GPT-6.3 Astra')),
    setup: relative([...document.querySelectorAll(`#${surface} button`)].find((button) => button.textContent === 'jaz')),
    logo: relative(document.querySelector(`#${surface} canvas[role="img"]`)),
    tile: tile && { ...relative(tile), radius: parseFloat(getComputedStyle(tile).borderTopLeftRadius) },
  }
}

Object.assign(window, {
  frame,
  layout,
  // The centre of a surface's draft, in window coordinates.
  draft(surface: string) {
    const r = rect(document.querySelector(`#${surface} textarea`))
    return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  },
  // The quoted selection's chip, and two points level with the middle of the
  // preview that rises above it: one inside the preview, one just beside it.
  chip() {
    const r = rect(document.querySelector('#quote .group'))
    return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  },
  preview() {
    const preview = [...document.querySelectorAll('#quote div')].find((element) => element.textContent === QUOTE && !element.children.length)
    const r = rect(preview)
    const y = r && Math.round(r.top + r.height / 2)
    return r && { inside: { x: Math.round(r.left + 6), y }, beside: { x: Math.round(r.left - 8), y }, above: r.bottom < rect(card('quote'))!.top + 8 }
  },
  point(surface: string, label: string) {
    const r = rect(find(surface, label))
    return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  },
  // The card's height on each of the next frames.
  async heights(surface: string, frames: number) {
    const heights: number[] = []
    for (let i = 0; i < frames; i++) {
      await frame()
      heights.push(card(surface)?.getBoundingClientRect().height ?? 0)
    }
    return heights
  },
  menuItems: () => [...(document.querySelector('body > div > [data-escape-surface]')?.children ?? [])].map((row) => row.textContent?.trim()),
  // A screenshot dropped onto a composer through its file input.
  async attach(surface: string) {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 200
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), 'image/png'))
    const input = document.querySelector<HTMLInputElement>(`#${surface} input[type=file]`)!
    const files = new DataTransfer()
    files.items.add(new File([blob], 'Screenshot.png', { type: 'image/png' }))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  },
  effects: (on: boolean) => setAppearance({ effects: on }),
  sent: () => sent.splice(0),
})
