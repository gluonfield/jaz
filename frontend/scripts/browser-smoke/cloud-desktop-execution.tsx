import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@/components/ui/toast'
import { refreshCloudAccountStatus, resetCloudAccountState } from '@/lib/cloudAccount'
import { clientRuntime } from '@/lib/clientRuntime'
import { connectRemote, disconnectBackend } from '@/lib/connection'
import { getThemePref, setThemePref } from '@/lib/theme'
import { TitlebarProvider } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { Route as newRoute } from '@/routes/new'

export async function exerciseCloudDesktopExecution() {
  const host = document.createElement('div')
  host.className = 'fixed inset-0 z-10 bg-bg'
  document.body.append(host)
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const originalFetch = window.fetch
  const theme = getThemePref()
  const origin = 'http://127.0.0.1:5299'
  const folder = '/projects/example'
  const account = {
    active_workspace_id: 'workspace', connected: true, status: 'connected', url: 'https://workspace.example',
    capabilities: { cloud_environments: true, create_with_initial_message: true },
    user: { id: 'person', org_id: 'org', role: 'member' },
    workspaces: [{ id: 'workspace', url: 'https://workspace.example', org_id: 'org' }],
  }
  let localProjectReads = 0
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.origin)
    if (url.origin !== origin && !String(input).startsWith(`${clientRuntime.localBackendTransport}/`)) return originalFetch(input, init)
    switch (url.pathname) {
      case '/.well-known/jaz-server':
        return Response.json({ ok: true, mode: 'local', auth: 'none', capabilities: { create_with_initial_message: true } })
      case '/health':
        return Response.json({ ok: true, auth_required: false })
      case '/v1/cloud/status':
      case '/v1/cloud/sync':
        return Response.json(account)
      case '/v1/environments':
        return Response.json({ environments: [] })
      case '/v1/models':
        return Response.json({ models: [{ profile_id: 'cloud-model', provider: 'openai', default_model: 'gpt-5.4' }] })
      case '/v1/spaces':
        return Response.json({ spaces: [{ id: 'project-1', name: 'Example project', visibility: 'private' }] })
      case '/v1/project-folders':
        return Response.json({ 'project-1': folder })
      case '/v1/cloud/machine-bridge':
        return Response.json({ connected: true, device_id: 'fixture-device', config: { allow_exec: true, grants: [{ id: 'fixture-grant', root_path: folder, mode: 'rw' }] } })
      case '/v1/machines':
        return Response.json({ machines: [] })
      case '/v1/settings/agents':
        return Response.json({ acp: {}, providers: [] })
      case '/v1/projects':
        localProjectReads++
        return Response.json({ projects: [{ name: 'Offline project', path: '/offline' }] })
      case '/v1/filesystem/dirs':
        return Response.json({ path: folder, git: url.searchParams.get('path') === folder, revision: { branch: 'main' }, dirs: [] })
      default:
        return Response.json({ error: 'Unavailable in the execution fixture' }, { status: 404 })
    }
  }
  const rootRoute = createRootRoute({
    component: () => <VoiceProvider><TitlebarProvider><ToastProvider><Outlet /></ToastProvider></TitlebarProvider></VoiceProvider>,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([createRoute({
      getParentRoute: () => rootRoute, path: '/new', component: newRoute.options.component, validateSearch: newRoute.options.validateSearch,
    })]),
    history: createMemoryHistory({ initialEntries: ['/new?space=project-1'] }),
  })
  const until = async <T,>(find: () => T | undefined | null | false) => {
    const deadline = Date.now() + 6000
    for (;;) {
      const found = find()
      if (found) return found
      if (Date.now() > deadline) throw new Error(`Cloud execution control missing: ${find.toString()} — ${host.textContent}`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const capture = async (name: string) => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await until(() => !document.documentElement.getAnimations({ subtree: true }).some((animation) =>
      animation.playState === 'running' && animation.effect?.getComputedTiming().endTime !== Infinity,
    ))
    await window.smoke.capture(name)
  }
  try {
    const error = await connectRemote(origin)
    if (error) throw new Error(error)
    await refreshCloudAccountStatus()
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    const project = () => host.querySelector<HTMLButtonElement>('[aria-label="Project: Example project"]')
    const workIn = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label^="Work in: ${name}"]`)
    await until(project)
    await until(() => workIn('Cloud'))
    setThemePref('light')
    await capture('cloud-execution-light')
    workIn('Cloud')!.click()
    const local = await until(() => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((button) => button.textContent === 'This machine'))
    local.click()
    await until(() => workIn('This machine'))
    await until(() => host.querySelector('[aria-label="Run on a git worktree"][aria-checked="true"]'))
    await until(project)
    if (localProjectReads) throw new Error('Cloud composer loaded offline folder bookmarks')
    await capture('cloud-this-machine-light')
    setThemePref('dark')
    await capture('cloud-this-machine-dark')
    workIn('This machine')!.click()
    const cloudRow = await until(() => [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find((button) => button.textContent?.startsWith('Cloud')))
    cloudRow.click()
    const defaults = await until(() => [...document.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')].find((button) => button.textContent === 'Default environment'))
    defaults.click()
    await until(() => workIn('Cloud'))
    await capture('cloud-execution-dark')
  } finally {
    root.unmount()
    host.remove()
    client.clear()
    disconnectBackend()
    resetCloudAccountState()
    setThemePref(theme)
    window.fetch = originalFetch
  }
}
