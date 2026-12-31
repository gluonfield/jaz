import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@/components/ui/toast'
import { machineBridgeQueryKey } from '@/lib/api/machineBridge'
import type { MachineFolderGrant } from '@/lib/api/serverTypes'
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
  const alias = '/work/example & tests'
  const folder = '/projects/default/example & tests'
  const other: MachineFolderGrant = { id: 'other', root_path: '/projects/default2', mode: 'rw' }
  let grant: MachineFolderGrant | undefined = { id: 'workspace', root_path: '/projects/default', mode: 'rw' }
  let allowExec = false
  let connected = true
  const updates: string[] = []
  const reviews: MachineFolderGrant[][] = []
  let submission: { model_profile_id: string; device_grant_id: string; device_cwd: string; executor_target: string } | undefined
  const account = {
    active_workspace_id: 'workspace', connected: true, status: 'connected', url: 'https://workspace.example',
    capabilities: { cloud_environments: true, create_with_initial_message: true },
    user: { id: 'person', org_id: 'org', role: 'member' },
    workspaces: [{ id: 'workspace', url: 'https://workspace.example', org_id: 'org' }],
  }
  let localProjectReads = 0
  let localAgentReads = 0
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
        return Response.json({ models: [
          { profile_id: 'cloud-model', provider: 'openai', display_name: 'Workspace', default_model: 'gpt-5.4' },
          { profile_id: 'acp:personal', provider: 'anthropic', display_name: 'Personal', default_model: 'claude' },
        ] })
      case '/v1/spaces':
        return Response.json({ spaces: [{
          id: 'project-1', name: 'Example project', visibility: 'private',
          local_folders: [{ id: 'fld_example', device_id: 'fixture-device', path: alias, label: 'example', is_default: true, worktree_mode: 'lazy' }],
        }] })
      case '/v1/cloud/machine-bridge':
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body))
          if (body.expected_revision !== 'reviewed') throw new Error('Missing reviewed sharing revision')
          reviews.push(body.grants)
          grant = body.grants[0]
          allowExec = body.allow_exec
        }
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body))
          updates.push(JSON.stringify(body))
          if (body.allow_exec) allowExec = true
          if (body.directory === folder) grant = { id: 'example', root_path: folder, mode: 'rw' }
          connected = false
        }
        return Response.json({ revision: 'reviewed', connected, device_id: 'fixture-device', config: { enabled: true, allow_exec: allowExec, grants: grant ? [grant, other] : [other] } })
      case '/v1/cloud/machine-bridge/folder':
        if (url.searchParams.get('path') !== alias) throw new Error('Wrong project folder')
        return Response.json({ path: folder, grant_id: grant?.id, mode: grant?.mode })
      case '/v1/threads':
        if (init?.method === 'POST') {
          submission = JSON.parse(String(init.body))
          return Response.json({ error: 'Folder changed' }, { status: 403 })
        }
        return Response.json({ threads: [] })
      case '/v1/machines':
        return Response.json({ machines: [] })
      case '/v1/settings/agents':
        localAgentReads++
        return Response.json({ acp: {}, providers: [] })
      case '/v1/projects':
        localProjectReads++
        return Response.json({ projects: [{ name: 'Offline project', path: '/offline' }] })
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
    const chooseThisMachine = async () => {
      workIn('Cloud')!.click()
      const local = await until(() => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((button) => button.textContent === 'This machine'))
      local.click()
      await until(() => workIn('This machine'))
    }
    await chooseThisMachine()
    await until(project)
    if (localProjectReads) throw new Error('Cloud composer loaded offline folder bookmarks')
    const action = (name: string) => [...host.querySelectorAll('button')].find((button) => button.textContent === name)
    const refresh = () => client.invalidateQueries({ queryKey: machineBridgeQueryKey })
    const ready = () => host.querySelector<HTMLTextAreaElement>('textarea:enabled')
    const reconnect = async () => {
      await until(() => host.textContent?.includes('Connecting to this machine'))
      if (ready()) throw new Error('Composer enabled before reconnect')
      connected = true
      await refresh()
      return until(ready)
    }
    setThemePref('dark')
    const commands = await until(() => action('Allow commands'))
    if (action('Allow folder') || ready()) throw new Error('Inherited grant confused with command access')
    await capture('cloud-allow-commands')
    commands.click()
    const draft = await reconnect()
    if (updates[0] !== '{"allow_exec":true}') throw new Error('Enabling commands modified folder grants')
    await capture('cloud-this-machine-dark')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'Review these changes')
    draft.dispatchEvent(new Event('input', { bubbles: true }))
    const send = await until(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send message"]:enabled'))
    send.click()
    const request = await until(() => submission)
    if (localAgentReads || request.model_profile_id !== 'cloud-model') {
      throw new Error('This machine must use the selected Cloud profile')
    }
    if (request.device_grant_id !== 'workspace' || request.device_cwd !== folder || request.executor_target !== 'device:fixture-device') {
      throw new Error('The submitted device folder did not match the inherited grant')
    }
    const dismiss = await until(() => document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss notification"]'))
    dismiss.click()
    await until(() => !dismiss.isConnected && ready())
    grant = { id: 'docs', root_path: folder, mode: 'ro' }
    await refresh()
    await until(() => host.textContent?.includes('read-only'))
    if (action('Allow folder') || ready()) throw new Error('Read-only access allowed an implicit upgrade')
    const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === label)
    for (const decision of ['Cancel', 'Save access']) {
      const review = await until(() => action('Review access'))
      review.click()
      const access = await until(() => document.querySelector<HTMLButtonElement>(`[aria-label="Access to ${folder}"]`))
      access.click()
      const write = await until(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'Read & write'))
      write.click()
      await until(() => dialogButton('Save access')?.disabled === false)
      if (reviews.length) throw new Error('Folder permissions changed before confirmation')
      dialogButton(decision)!.click()
      await until(() => !dialogButton('Cancel'))
    }
    await until(ready)
    if (!allowExec || JSON.stringify(reviews) !== JSON.stringify([[{ id: 'docs', root_path: folder, mode: 'rw' }, other]])) {
      throw new Error('Saving access changed unrelated grants or command permissions')
    }
    grant = undefined
    await refresh()
    await until(() => action('Allow folder'))
    if (!host.textContent?.includes(folder) || ready()) throw new Error('Missing folder access must show the exact path and block sending')
    await capture('cloud-allow-folder-dark')
    setThemePref('light')
    await capture('cloud-allow-folder-light')
    await window.smoke.resize(390, 800)
    await until(() => window.innerWidth === 390 && !workIn('This machine'))
    await capture('cloud-allow-folder-narrow')
    const narrow = await until(() => action('Allow folder'))
    if (narrow.getBoundingClientRect().right > window.innerWidth) throw new Error('Allow folder overflowed a narrow composer')
    await window.smoke.resize(1050, 850)
    await until(() => workIn('This machine'))
    const confirm = await until(() => action('Allow folder'))
    confirm.click()
    const restored = await reconnect()
    if (updates.length !== 2 || updates[1] !== JSON.stringify({ directory: folder }) || restored.value !== 'Review these changes') {
      throw new Error('Allow folder changed other settings or lost the draft')
    }
    await capture('cloud-this-machine-light')
    setThemePref('dark')
    workIn('This machine')!.click()
    const cloudRow = await until(() => [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find((button) => button.textContent?.startsWith('Cloud')))
    cloudRow.click()
    const defaults = await until(() => [...document.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')].find((button) => button.textContent === 'Default environment'))
    defaults.click()
    await until(() => workIn('Cloud'))
    await capture('cloud-execution-dark')

    await chooseThisMachine()
    const profile = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label^="Model:"][aria-label*="agent: ${name}"]`)
    const model = await until(() => profile('Workspace'))
    model.click()
    const personal = await until(() => document.querySelector<HTMLButtonElement>('[role="tab"][aria-label="Personal"]'))
    personal.click()
    await until(() => profile('Personal'))
    account.user.id = 'another'
    await refreshCloudAccountStatus()
    await until(() => profile('Workspace') && workIn('Cloud'))
    const fresh = await until(ready)
    if (fresh.value) throw new Error('The previous account’s draft was restored')
    account.user.id = 'person'
    await refreshCloudAccountStatus()
    await until(() => profile('Personal') && ready()?.value === 'Review these changes')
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
