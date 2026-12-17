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

Object.assign(window, {
  effects: (on: boolean) => {
    setAppearance({ effects: on })
    return true
  },
  state: () => ({
    hidden: launcher.hidden,
    opened: launcher.opened,
    carried: launcher.carried,
    card: rounded(launcher.cards.at(-1) as DOMRect | null | undefined),
    box: rounded(document.querySelector('textarea')?.parentElement?.getBoundingClientRect()),
    tiles: document.querySelectorAll('img[alt="Screenshot"]').length,
    focused: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName,
    menu: document.querySelector('[aria-haspopup="dialog"]')?.getAttribute('aria-expanded'),
  }),
})
