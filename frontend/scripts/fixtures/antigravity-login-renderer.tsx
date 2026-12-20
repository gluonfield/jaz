import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { ACPAgentsSettings } from '@/components/settings/ACPAgentsSettings'
import type { AgentSettings } from '@/lib/api/types'
import { keys } from '@/lib/query/keys'

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
client.setQueryData<AgentSettings>(keys.agentSettings, {
  agents: ['antigravity'],
  providers: [],
  acp: { antigravity: { enabled: false } },
  acp_options: { antigravity: { supports_auth: true, reasoning_efforts: [] } },
  acp_auth: { antigravity: {
    authenticated: false, ready: false, api_key_configured: false, login_command: 'agy', login_command_available: true,
  } },
})

const pending = Promise.withResolvers<void>()
const requests: unknown[] = []
const job = { id: 'login', agent: 'antigravity', status: 'running', opens_browser: true, auth_url: 'https://accounts.google.com/test', output: '' }
window.fetch = async (input, init) => {
  const { pathname } = new URL(String(input))
  if (pathname === '/.well-known/jaz-server') return Response.json({ ok: true, mode: 'local', auth: 'none' })
  if (pathname === '/v1/acp/agents/antigravity/auth/login') {
    requests.push(JSON.parse(String(init?.body)).google_cloud)
    await pending.promise
    return Response.json(job)
  }
  if (pathname === '/v1/acp/auth-logins/login/input') {
    job.auth_url = ''
    job.output = 'Connecting to Google Cloud…'
    return Response.json(job)
  }
  if (pathname === '/v1/acp/auth-logins/login') return Response.json(job)
  return Response.json({}, { status: 404 })
}

async function until(ready: () => unknown) {
  for (let frame = 0; frame < 300; frame++) {
    if (ready()) return
    await new Promise(requestAnimationFrame)
  }
  throw new Error('Timed out waiting for ' + ready)
}

async function scenario() {
  createRoot(document.body).render(
    <QueryClientProvider client={client}><ACPAgentsSettings onOpenProviders={() => {}} /></QueryClientProvider>,
  )
  const button = (label: string) => document.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')
  const signIn = () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Sign in with Google')!
  const project = () => document.querySelector<HTMLInputElement>('[aria-label="Google Cloud project ID"]')
  await until(() => button('Expand Antigravity'))
  button('Expand Antigravity')!.click()
  await until(() => button('Antigravity account'))
  button('Antigravity account')!.click()
  const payg = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((e) => e.textContent?.includes('Pay-as-you-go'))
  await until(payg)
  payg()!.click()
  await until(project)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(project(), 'example-project')
  project()!.dispatchEvent(new Event('input', { bubbles: true }))
  await until(() => !signIn().disabled)
  signIn().click()
  await until(() => requests.length && document.body.textContent?.includes('Starting sign-in'))
  pending.resolve()
  await until(() => document.body.textContent?.includes('Finish sign-in in your browser'))
  const code = () => document.querySelector<HTMLInputElement>('[aria-label="Authorization code"]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(code(), 'test-code')
  code()!.dispatchEvent(new Event('input', { bubbles: true }))
  await until(() => !code()!.form!.querySelector<HTMLButtonElement>('button')!.disabled)
  code()!.form!.requestSubmit()
  await until(() => document.body.textContent?.includes('Connecting to Google Cloud'))
  return { requests, project: project()?.value, locked: signIn().disabled, acceptsCode: Boolean(code()) }
}

Object.assign(window, { scenario })
