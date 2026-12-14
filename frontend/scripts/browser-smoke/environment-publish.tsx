import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { EnvironmentEditor } from '@/components/environments/EnvironmentEditor'
import { ToastProvider } from '@/components/ui/toast'
import { environmentsQuery, type CloudEnvironmentDetail } from '@/lib/api/cloudEnvironments'
import { connectRemote, disconnectBackend } from '@/lib/connection'
import { keys } from '@/lib/query/keys'
import { getThemePref, setThemePref } from '@/lib/theme'
import { TitlebarProvider } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { Route as newRoute } from '@/routes/new'

export async function exerciseEnvironmentPublish() {
  await exercisePublishResponse(200)
  await exercisePublishResponse(201)
  await exercisePublishResponse(202)
  await exercisePublishResponse(202, 'legacy')
  await exercisePublishResponse(200, 'workspace changed')
}

async function exercisePublishResponse(status: 200 | 201 | 202, scenario?: 'legacy' | 'workspace changed') {
  const legacy = scenario === 'legacy'
  const detail: CloudEnvironmentDetail = {
    id: 'env-example', name: 'New environment', owner_user_id: 'u1', can_edit: true, visibility: 'only_me',
    repos: [], updated_at: '', revision: 1, egress_ceiling: 'allowlist', package_manager_domains: [],
    oidc_connections: [], tailscale_key_set: false,
    draft: {
      name: 'New environment', description: '', visibility: 'only_me',
      repos: [{ repo: 'example/api' }, { repo: 'example/web' }], install_script: '', start_skill: '',
      egress: { all: false, package_manager_domains: true, additional_allowed_domains: [] },
      http_secrets: [], env_vars: [], oidc_connection_ids: [],
    },
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(environmentsQuery.queryKey, [])
  const host = document.createElement('div')
  host.className = 'fixed inset-0 z-10 bg-bg'
  document.body.append(host)
  const root = createRoot(host)
  const originalFetch = window.fetch
  const theme = getThemePref()
  const firstPublish = Promise.withResolvers<void>()
  const catalog = Promise.withResolvers<void>()
  let publishes = 0
  let refreshedCatalog = false
  let detailUnavailable = false
  let stalePublishedVersion = false
  const origin = 'https://workspace.example'
  const environmentPath = `/v1/environments/${detail.id}`
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.origin)
    if (url.origin !== origin) return originalFetch(input, init)
    switch (url.pathname) {
      case '/.well-known/jaz-server':
        return Response.json({ ok: true, mode: 'cloud', auth: 'oidc', capabilities: { cloud_environments: true } })
      case '/v1/auth/me':
        return Response.json({ id: 'u1', org_id: 'org1', role: 'member', email: 'member@example.com', display_name: 'Example Member' })
      case '/v1/models':
        return Response.json({ models: [{ profile_id: 'example-model', provider: 'openai', default_model: 'gpt-5.4' }] })
      case environmentPath:
        if (detailUnavailable) return Response.json({ error: 'Temporary connection error.' }, { status: 503 })
        if (stalePublishedVersion) {
          stalePublishedVersion = false
          return Response.json({ ...detail, published_version: undefined })
        }
        return Response.json(detail)
      case environmentPath + '/draft': {
        const input = JSON.parse(String(init?.body))
        if (input.revision !== detail.revision) return Response.json({ error: 'Draft changed' }, { status: 409 })
        detail.draft = input.draft
        detail.name = detail.draft.name
        detail.revision++
        return Response.json(detail)
      }
      case environmentPath + '/publish': {
        if (JSON.parse(String(init?.body)).revision !== 2 || detail.draft.name !== 'API workspace') {
          return Response.json({ error: 'Publish did not save the current draft' }, { status: 409 })
        }
        publishes++
        if (legacy && publishes === 1) {
          await firstPublish.promise
          return Response.json({ error: 'Connect GitHub in Plugins first.' }, { status: 403 })
        }
        if (scenario === 'workspace changed') await firstPublish.promise
        if (legacy) {
          detail.publish = { version: 1, revision: detail.revision, status: 'preparing', stage: 'queued' }
        } else {
          detail.published_version = 1
          detail.repos = detail.draft.repos
          detail.publish = { version: 1, revision: detail.revision, status: 'published', snapshot_status: status === 201 ? undefined : 'queued' }
        }
        return Response.json(detail, { status })
      }
      case '/v1/environments': {
        if (detail.published_version === undefined) return Response.json({ environments: [{ ...detail, publish: undefined }] })
        refreshedCatalog = true
        await catalog.promise
        return Response.json({ environments: [detail] })
      }
      default:
        return Response.json({ error: 'Unavailable in the environment fixture' }, { status: 503 })
    }
  }
  const rootRoute = createRootRoute({
    component: () => <VoiceProvider><TitlebarProvider><ToastProvider><Outlet /></ToastProvider></TitlebarProvider></VoiceProvider>,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/setup',
        component: () => (
          <aside aria-label="Cloud environment" className="ml-auto h-full w-[min(540px,100%)] border-l border-border bg-panel">
            <EnvironmentEditor environmentId={detail.id} agentWorking={false} />
          </aside>
        ),
      }),
      createRoute({ getParentRoute: () => rootRoute, path: '/new', component: newRoute.options.component, validateSearch: newRoute.options.validateSearch }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/setup'] }),
  })
  const button = (label: string) => [...host.querySelectorAll('footer button')].find((item) => item.textContent === label)
  const until = async (message: string, condition: () => unknown) => {
    const deadline = Date.now() + 6000
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`Publish ${status} ${scenario ?? ''}: ${message}. ${host.textContent}`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const capture = async (name: string) => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await until('Screenshot had unfinished transitions', () => !document.documentElement.getAnimations({ subtree: true }).some((animation) =>
      animation.playState === 'running' && animation.effect?.getComputedTiming().endTime !== Infinity,
    ))
    await window.smoke.capture(name)
  }
  try {
    focusManager.setFocused(true)
    const connectionError = await connectRemote(origin + '#token=fixture')
    if (connectionError) throw new Error(connectionError)
    root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    await until('Editor did not load', () => button('Publish'))
    const name = host.querySelector<HTMLInputElement>('[aria-label="Environment name"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'API workspace')
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await until('Editor did not register the change', () => button('Save draft')?.disabled === false)
    button('Publish')!.click()
    if (scenario === 'workspace changed') {
      await until('Publish request did not start', () => publishes === 1)
      root.unmount()
      client.removeQueries({ queryKey: keys.cloud })
      firstPublish.resolve()
      await until('Publish did not finish', () => client.isMutating() === 0)
      if (client.getQueryData(environmentsQuery.queryKey)?.length || refreshedCatalog) {
        throw new Error('Publication from a previous workspace entered the active catalog')
      }
      return
    }
    if (legacy) {
      await until('Publish did not confirm the save while the request was pending', () =>
        publishes === 1 && host.textContent?.includes('Publishing…') && host.textContent.includes('Draft saved.'),
      )
      if (!button('Publish')?.disabled) throw new Error('A second Publish is possible while the first request is pending')
      firstPublish.resolve()
      await until('Request error was hidden', () => host.querySelector('[role="alert"]')?.textContent?.includes('Connect GitHub'))
      button('Publish')!.click()
      await until('Queue acknowledgement was hidden', () => host.textContent?.includes('Publish queued') && host.textContent.includes('Draft saved.'))
      if (button('Use in new chat')) throw new Error('The editor offered a chat before the version was published')

      detailUnavailable = true
      await until('Polling error was hidden or removed the form', () => host.querySelector('[role="alert"]')?.textContent?.includes('Temporary connection error') && name.isConnected)
      detailUnavailable = false
      detail.publish = { ...detail.publish!, status: 'failed', error: 'The install script exited with an error.' }
      await until('Build failure was hidden', () => host.querySelector('[role="alert"]')?.textContent?.includes('install script exited'))
      button('Publish')!.click()
      await until('Publish could not be retried', () => publishes === 3 && host.textContent?.includes('Publish queued'))
      detail.publish = { ...detail.publish!, stage: 'preparing' }
      await until('Snapshot status was hidden', () => host.textContent?.includes('Preparing to publish'))
      setThemePref('dark')
      await capture('environment-preparing-dark')
      detail.publish = { version: 1, revision: detail.revision, status: 'published' }
      detail.published_version = 1
      detail.repos = detail.draft.repos
      stalePublishedVersion = true
    }
    await until('Publication did not refresh the catalog and immediately offer a chat', () => refreshedCatalog && button('Use in new chat')?.disabled === false)
    const cached = client.getQueryData(environmentsQuery.queryKey)?.find((entry) => entry.id === detail.id)
    if (!cached || 'draft' in cached || cached.repos.length !== detail.draft.repos.length) {
      throw new Error('The shared list does not contain the confirmed environment summary')
    }
    if (status === 200) {
      if (!host.textContent?.includes('Warming the snapshot')) throw new Error('Published snapshot warming was hidden')
      setThemePref('dark')
      await capture('environment-published-dark')
      setThemePref('light')
      await capture('environment-published-light')
      detail.publish = { ...detail.publish!, snapshot_status: 'failed', snapshot_error: 'Snapshot build exited with an error.' }
      await until('Snapshot failure was hidden or made the publication unavailable', () =>
        host.querySelector('[role="alert"]')?.textContent?.includes('Snapshot build exited') && button('Use in new chat')?.disabled === false,
      )
      button('Retry snapshot')!.click()
      await until('Snapshot retry did not warm the same published version', () =>
        publishes === 2 && host.textContent?.includes('Warming the snapshot') && button('Use in new chat')?.disabled === false,
      )
      detail.publish = { ...detail.publish!, snapshot_status: 'ready' }
      await until('Snapshot readiness was not picked up', () => !host.textContent?.includes('Warming the snapshot'))
    }
    button('Use in new chat')!.click()
    await until('New Chat waited for the catalog or lost the environment', () => host.querySelector('button[aria-label="Work in: Cloud, API workspace"]'))
    catalog.resolve()
    if (status === 200) {
      await until('The New Chat composer did not finish opening', () =>
        host.querySelector('button[aria-label="Work in: Cloud, API workspace"]') && host.querySelector('textarea:enabled'),
      )
      await capture('environment-new-chat-light')
    }
  } finally {
    firstPublish.resolve()
    catalog.resolve()
    root.unmount()
    client.clear()
    host.remove()
    focusManager.setFocused(undefined)
    setThemePref(theme)
    disconnectBackend()
    window.fetch = originalFetch
  }
}
