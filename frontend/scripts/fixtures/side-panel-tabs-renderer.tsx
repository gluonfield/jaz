import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router'
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserWorkspace } from '@/components/browser/BrowserWorkspace'
import { SidePanel } from '@/components/session/SidePanel'
import { SidePanelCard } from '@/components/session/SidePanelDrawer'
import { SidePanelStateProvider, useSidePanelState } from '@/components/session/SidePanelState'
import { appsQuery } from '@/lib/api/apps'
import { mcpEntrypointsQuery } from '@/lib/api/mcp'
import { sessionFileQuery } from '@/lib/api/sessions'
import type { Session } from '@/lib/api/types'
import { installKeyboardFocus } from '@/lib/dom/keyboardFocus'

// The real side panel on its desktop card with three files open and the middle
// one showing.
const session = { id: 'thread', runtime_ref: { cwd: '/work' } } as Session
const files = ['/work/Plan.md', '/work/main.go', '/work/notes.txt']
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
for (const path of files) client.setQueryData(sessionFileQuery(session.id, path).queryKey, { path, content: 'package main\n', size: 13 })
client.setQueryData(appsQuery({ scope: 'mine', sourceThreadId: session.id }).queryKey, [])
client.setQueryData(mcpEntrypointsQuery.queryKey, [])
window.fetch = async () => new Response('{}', { status: 500 })
installKeyboardFocus()

function Panel() {
  const state = useSidePanelState(session.id, { startOpen: true, followBrowser: false })
  const { mode, toggleMode, openFile, selectTab, tabs } = state
  useEffect(() => {
    if (mode !== 'tabs') toggleMode('tabs')
  }, [mode, toggleMode])
  useEffect(() => {
    for (const path of files) openFile(path)
  }, [openFile])
  useEffect(() => {
    if (tabs.length < files.length) return
    selectTab(`file:${files[1]}`)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      Object.assign(window, { ready: true })
    }))
  }, [tabs.length, selectTab])
  return (
    <div style={{ width: 560, height: '100vh' }}>
      <SidePanelCard open>
        <SidePanel
          session={session}
          panel={state}
          canvas={() => null}
          newTab={null}
          subagents={[]}
          spawnedThreads={[]}
          working={false}
          asking={false}
          sideChatEvents={[]}
          onSend={async () => {}}
          onSendSideChat={async () => {}}
        />
      </SidePanelCard>
    </div>
  )
}

const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() })
createRoot(document.body.appendChild(document.createElement('div'))).render(
  <QueryClientProvider client={client}>
    <RouterContextProvider router={router}>
      <SidePanelStateProvider>
        <BrowserWorkspace>
          <Panel />
        </BrowserWorkspace>
      </SidePanelStateProvider>
    </RouterContextProvider>
  </QueryClientProvider>,
)
