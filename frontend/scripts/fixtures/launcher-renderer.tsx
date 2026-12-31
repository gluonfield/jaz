import { launcher } from './launcher-runtime'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@/components/ui/toast'
import { setAppearance } from '@/lib/appearance'
import { Route } from '@/routes/launcher'

// The real ⌥Space launcher filling the window, as the launcher root mounts it.
const Launcher = Route.options.component!
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
document.body.style.cssText = 'margin:0;height:100vh'
createRoot(document.body).render(
  <QueryClientProvider client={client}>
    <ToastProvider>
      <main className="h-full overflow-hidden">
        <Launcher />
      </main>
    </ToastProvider>
  </QueryClientProvider>,
)

const rounded = (rect: { x: number; y: number; width: number; height: number } | null | undefined) =>
  rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : rect
const center = (label: string) => {
  const { x, y, width, height } = document.querySelector(`[aria-label="${label}"]`)!.getBoundingClientRect()
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}

Object.assign(window, {
  effects: (on: boolean) => {
    setAppearance({ effects: on })
    return true
  },
  center,
  emitDictation: (event: Parameters<typeof launcher.emitDictation>[0]) => {
    launcher.emitDictation(event)
    return true
  },
  dictationBounds: () => {
    const card = document.querySelector('textarea')?.parentElement?.getBoundingClientRect()
    const cancel = document.querySelector('[aria-label="Cancel dictation"]')?.getBoundingClientRect()
    const stop = document.querySelector('[aria-label="Finish dictation"]')?.getBoundingClientRect()
    const send = document.querySelector('[aria-label="Finish and send"]')?.getBoundingClientRect()
    const preview = document.querySelector('[data-escape-surface] [aria-live="polite"]')
    const previewRect = preview?.getBoundingClientRect()
    const inside = (rect?: DOMRect) =>
      Boolean(card && rect && rect.top >= card.top - 1 && rect.bottom <= card.bottom + 1 && rect.left >= card.left - 1 && rect.right <= card.right + 1)
    return {
      controlsInsideCard: inside(cancel) && inside(stop) && inside(send),
      previewAboveControls: Boolean(previewRect && cancel && previewRect.bottom <= cancel.top + 1),
      scrollable: Boolean(preview && preview.scrollHeight > preview.clientHeight && preview.scrollTop > 0),
      buttonSize: send ? Math.round(send.height) : null,
    }
  },
  state: () => ({
    hidden: launcher.hidden,
    opened: launcher.opened,
    carried: launcher.carried,
    glass: rounded(launcher.glass.at(-1)),
    box: rounded(document.querySelector('textarea')?.parentElement?.getBoundingClientRect()),
    tiles: document.querySelectorAll('img[alt="Screenshot"]').length,
    focused: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName,
    menu: document.querySelector('[aria-haspopup="dialog"]')?.getAttribute('aria-expanded'),
    dictating: Boolean(document.querySelector('[aria-label="Cancel dictation"]')),
    cancels: launcher.cancels,
  }),
})
