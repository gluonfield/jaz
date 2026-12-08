import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PublicSharePage } from '@/components/share/PublicSharePage'
import { TooltipLayer } from '@/components/ui/Tooltip'
import { installKeyboardFocus } from '@/lib/dom/keyboardFocus'

// A snapshot does not change while it is read, so nothing is fetched twice.
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, retry: 1, refetchOnWindowFocus: false } },
})

export function mountPublicShare(token: string) {
  installKeyboardFocus()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <PublicSharePage token={token} />
        <TooltipLayer />
      </QueryClientProvider>
    </StrictMode>,
  )
}
