import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import type { ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanelStateProvider } from '@/components/session/SidePanelState'

export function mountSidePanel(client: QueryClient, Panel: ComponentType) {
  const router = createRouter({
    routeTree: createRootRoute({ component: Panel }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  const root = createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div')))
  const render = (thread: boolean) => root.render(
    <QueryClientProvider client={client}>
      <SidePanelStateProvider>
        <BrowserWorkspace>
          {thread && <RouterProvider router={router} />}
        </BrowserWorkspace>
      </SidePanelStateProvider>
    </QueryClientProvider>,
  )
  render(true)
  return () => render(false)
}
