import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@/components/ui/toast'
import type { MachineBridgeShareConfig } from '@/lib/api/machineBridge'
import type { Project } from '@/lib/api/projects'
import { TitlebarProvider, TitlebarSlotOutlet } from '@/lib/titlebar'
import { VoiceProvider } from '@/lib/voice/VoiceProvider'
import { Route } from '@/routes/new'

const changes: object[] = []
const thread = Promise.withResolvers<object>()
const config: MachineBridgeShareConfig = { enabled: true, display_name: 'Laptop', grants: [], allow_exec: false }
const project: Project = { id: 'project', name: 'Project', description: '', role: 'admin', archived: false, default_model: '', repos: [{ repo: 'retired/other', repo_id: 14, mount_dir: 'other' }] }
const folder = '/work/checkout'

const launch = Promise.withResolvers<Response>()
window.fetch = async (input, init) => {
  const url = new URL(String(input))
  if (url.pathname === '/.well-known/jaz-server') return Response.json({ ok: true, mode: 'local', auth: 'none' })
  if (url.pathname === '/v1/cloud/status' || url.pathname === '/v1/cloud/sync') {
    return Response.json({
      connected: true,
      user: { id: 'owner', role: 'admin' },
      workspaces: [{ id: 'workspace' }],
      capabilities: { voice: true, create_with_initial_message: true },
    })
  }
  if (url.pathname.endsWith('/github/status')) return Response.json({ configured: true, user_linked: true })
  if (url.pathname.endsWith('/github/repos')) {
    return Response.json({ user_linked: true, repos: [{ full_name: 'acme/later', repo_id: 13, default_branch: 'main' }] })
  }
  if (url.pathname === '/v1/spaces') return Response.json({ spaces: [project] })
  if (url.pathname.endsWith('/models')) return Response.json([{ profile_id: 'profile', provider: 'vertex', default_model: 'gemini' }])
  if (url.pathname === '/v1/settings/voice') return Response.json({ provider: 'openai', providers: [{ id: 'openai', available: true }] })
  if (url.pathname === '/v1/filesystem/dirs') {
    const path = url.searchParams.get('path') || folder
    const dirs = path === folder ? [{ name: 'src', path: folder + '/src' }] : []
    return Response.json({ path, dirs })
  }
  if (url.pathname === '/v1/threads') {
    thread.resolve(JSON.parse(String(init?.body)))
    return launch.promise
  }
  if (url.pathname.endsWith('/machine-bridge/folder')) {
    const path = url.searchParams.get('path') || (config.grants.length === 1 ? config.grants[0].root_path : '')
    const grant = config.grants.find((item) => item.root_path === path || path.startsWith(item.root_path + '/'))
    return Response.json({ path, grant_id: grant?.id, mode: grant?.mode })
  }
  if (url.pathname.endsWith('/machine-bridge')) {
    if (init?.method === 'PATCH') {
      const change = JSON.parse(String(init.body))
      changes.push(change)
      if (change.directory) config.grants.push({ id: 'work', mode: 'rw', root_path: change.directory })
      if (change.allow_exec) config.allow_exec = true
    }
    return Response.json({ connected: true, device_id: 'laptop', config })
  }
  return new Response('{}', { status: 404 })
}

const root = createRootRoute()
const page = createRoute({
  getParentRoute: () => root,
  path: '/new',
  validateSearch: Route.options.validateSearch,
  component: Route.options.component,
})
const router = createRouter({
  routeTree: root.addChildren([page]),
  history: createMemoryHistory({ initialEntries: ['/new?space=project'] }),
})
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
createRoot(document.body).render(
  <QueryClientProvider client={client}>
    <ToastProvider>
      <VoiceProvider>
        <TitlebarProvider>
          <header><TitlebarSlotOutlet /></header>
          <main className="h-screen"><RouterProvider router={router} /></main>
        </TitlebarProvider>
      </VoiceProvider>
    </ToastProvider>
  </QueryClientProvider>,
)

async function until<T>(read: () => T) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await new Promise(requestAnimationFrame)
  }
  throw new Error(document.body.innerText)
}

const button = (label: string) => until(() =>
  [...document.querySelectorAll<HTMLButtonElement>('button:enabled')].find((item) => item.textContent === label),
)

Object.assign(window, {
  async chooseRepository() {
    const picker = await until(() => document.querySelector<HTMLButtonElement>('[aria-label="Repositories: retired/other"]'))
    picker.click()
    const add = await button('acme/later')
    add.click()
    const remove = await until(() => document.querySelector<HTMLButtonElement>('[aria-label="Remove retired/other"]'))
    await until(() => remove.checkVisibility({ opacityProperty: true }))
    remove.click()
    await until(() => picker.ariaLabel === 'Repositories: acme/later')
    picker.click()
    const draft = await until(() => document.querySelector<HTMLTextAreaElement>('textarea:enabled'))
    draft.focus()
  },
  async prepare() {
    const location = await until(() => document.querySelector<HTMLButtonElement>('[aria-label^="Work in: Cloud"]'))
    const draft = await until(() => document.querySelector<HTMLTextAreaElement>('textarea:enabled'))
    await until(() => document.querySelector('[aria-label="Voice mode"]:enabled'))
    location.click()
    const machine = await button('This machine')
    machine.click()
    const choose = await button('Choose folder')
    const capsule = draft.closest('.rounded-composer')!.getBoundingClientRect()
    const blocked = {
      height: capsule.height,
      actionBelow: choose.getBoundingClientRect().top >= capsule.bottom,
      disabled: draft.disabled,
      voiceDisabled: Boolean(document.querySelector('[aria-label="Voice mode"]:disabled')),
    }
    choose.click()
    const steps: Record<string, number> = {}
    for (const label of ['Use folder', 'Allow folder', 'Allow commands']) {
      const action = await button(label)
      steps[label] = changes.length
      action.click()
    }
    await until(() => draft.isConnected && !draft.disabled)
    const change = await button('checkout')
    change.click()
    const child = await button('src')
    child.click()
    await until(() => document.querySelector<HTMLInputElement>('[aria-label="Folder path"]')?.value === folder + '/src')
    const use = await button('Use folder')
    use.click()
    await button('src')
    await until(() => !draft.disabled)
    draft.focus()
    return { blocked, steps }
  },
  async send() {
    const submit = await until(() => document.querySelector<HTMLButtonElement>('[aria-label="Send message"]:enabled'))
    submit.click()
    return { changes, thread: await thread.promise }
  },
  async duringLaunch() {
    const options = await until(() => document.querySelector<HTMLButtonElement>('header button[aria-haspopup="dialog"]'))
    options.click()
    const change = await until(() => document.querySelector<HTMLButtonElement>('[aria-label="Thread settings"] [aria-label^="Change folder:"]'))
    const locked = change.matches(':disabled')
    launch.resolve(Response.json({ id: 'chat', run_id: 'chat', status: 'idle' }))
    return locked
  },
})
