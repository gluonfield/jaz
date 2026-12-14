import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { ReconnectingBanner } from '@/components/launch/LaunchScreen'
import { MCPAppResult } from '@/components/apps/MCPAppResult'
import type { MCPAppEvent } from '@/lib/api/types'
import { Composer } from '@/components/session/Composer'
import { ProjectFilesPanel } from '@/components/projects/ProjectFilesPanel'
import { SidebarWorkspaceSwitcher } from '@/components/sidebar/SidebarWorkspaceSwitcher'
import { installFileDropGuard } from '@/components/ui/FileDrop'
import { ToastProvider } from '@/components/ui/toast'
import { apiBaseUrl, apiEmbeddedGetUrl, apiEventSourceUrl, apiUrl, get, post, setApiBaseUrl } from '@/lib/api/client'
import { openEventStream } from '@/lib/api/eventStream'
import { mcpAppQuery } from '@/lib/api/mcp'
import { projectsQuery } from '@/lib/api/projects'
import { openCanonicalThreadEvents } from '@/lib/api/sse'
import { currentCloudAccount, switchWorkspace } from '@/lib/cloudAccount'
import { backendTransportUrl } from '@/lib/clientRuntime'
import { connectRemote, useConnection } from '@/lib/connection'
import { readHealth } from '@/lib/connectionProbe'
import { sessionMessagesQuery, sidebarSessionsQuery } from '@/lib/api/sessions'
import { queryClient } from '@/lib/query/queryClient'
import { submitNewSession } from '@/routes/-newSessionSubmission'
import { LOCAL_BACKEND_URL } from '@shared/localBackend'

function Status() {
  const { status } = useConnection()
  document.documentElement.dataset.status = status
  return createElement(ReconnectingBanner, { show: status === 'reconnecting' })
}

queryClient.mount()
createRoot(document.body).render(createElement(Status))
installFileDropGuard()
let submission: Promise<string> | undefined
let stalledReads: Promise<string[]> | undefined
Object.assign(window, {
  fixture: {
    showWidgets: (html: string, apps: MCPAppEvent[]) => {
      const element = document.createElement('div')
      document.body.append(element)
      const root = createRoot(element)
      for (const app of apps) queryClient.setQueryData(mcpAppQuery(app.server_id, app.tool).queryKey, { html })
      root.render(createElement(QueryClientProvider, { client: queryClient },
        ...apps.map((app, key) => createElement(MCPAppResult, { key, app })),
      ))
      return () => {
        root.unmount()
        element.remove()
      }
    },
    showProject: () => {
      const element = document.body.appendChild(document.createElement('div'))
      const root = createRoot(element)
      root.render(<QueryClientProvider client={queryClient}>
        <ToastProvider><ProjectFilesPanel projectId="fixture" canEdit /></ToastProvider>
      </QueryClientProvider>)
      return () => {
        root.unmount()
        element.remove()
      }
    },
    showComposer: () => {
      const element = document.createElement('div')
      document.body.append(element)
      createRoot(element).render(createElement(QueryClientProvider, { client: queryClient },
        createElement(ToastProvider, null, createElement(Composer, {
          streaming: false,
          onSend: (text, options) => {
            let sessionId = ''
            submission = submitNewSession({}, text, options, (prompt) => { sessionId = prompt.sessionId })
              .then(() => sessionId, (error: Error) => error.message)
          },
        })),
      ))
    },
    get submission() { return submission },
    connect: () => connectRemote(LOCAL_BACKEND_URL + '#key=jaz_fixture'),
    health: () => readHealth(LOCAL_BACKEND_URL),
    chat: () => queryClient.fetchQuery(sessionMessagesQuery('stored-chat')),
    mutate: () => queryClient.getMutationCache().build(queryClient, { mutationFn: () => post('/fixture/mutate', { seen: true }) }).execute(undefined),
    remoteMutation: async (url: string) => {
      const original = apiBaseUrl()
      setApiBaseUrl(url)
      try {
        await queryClient.getMutationCache().build(queryClient, { mutationFn: () => post('/fixture/remote-mutate', { seen: true }) }).execute(undefined)
        return true
      } catch {
        return false
      } finally {
        setApiBaseUrl(original)
      }
    },
    get,
    post,
    apiUrl,
    apiBaseUrl,
    switchWorkspace,
    showWorkspaceSwitcher: () => {
      const element = document.body.appendChild(document.createElement('div'))
      createRoot(element).render(createElement(QueryClientProvider, { client: queryClient },
        createElement(ToastProvider, null, createElement(SidebarWorkspaceSwitcher)),
      ))
    },
    currentWorkspace: () => currentCloudAccount().activeWorkspaceId,
    projects: () => queryClient.fetchQuery(projectsQuery),
    sidebar: () => queryClient.fetchQuery(sidebarSessionsQuery),
    cloudReads: () => stalledReads,
    startCloudReads: () => {
      openEventStream('/v1/bots/events', {})
      openCanonicalThreadEvents('cloud-thread', 0, () => {})
      stalledReads = Promise.all(Array.from({ length: 6 }, (_, slot) =>
        get('/v1/spaces?slot=' + slot).then(() => 'completed', (error: Error) => error.name),
      ))
    },
    backendTransportUrl,
    embedded: () => apiEmbeddedGetUrl('/fixture/image'),
    stream: () => new Promise((resolve, reject) => {
      const source = new EventSource(apiEventSourceUrl('/fixture/events'))
      source.onmessage = (event) => {
        source.close()
        resolve(event.data)
      }
      source.onerror = () => {
        source.close()
        reject(new Error('Local event stream failed'))
      }
    }),
    offline: () => !onlineManager.isOnline(),
  },
})
