import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { ACPAgentsSettings } from '@/components/settings/ACPAgentsSettings'
import { setExperimentalFeatures } from '@/lib/experimentalFeatures'

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
let saved = false
const model = { value: 'gemini-test', label: 'Gemini Test', reasoning: { status: 'ready' } }

window.fetch = async (input, init) => {
  const { pathname } = new URL(String(input))
  if (pathname === '/.well-known/jaz-server') return Response.json({ ok: true, mode: 'local', auth: 'none' })
  if (pathname === '/v1/settings/agents') {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      saved = body.acp_keys.jaz === 'test-key' && !body.acp_keys.antigravity
    }
    return Response.json({
      agents: ['antigravity', 'jaz'],
      acp: { antigravity: { enabled: true }, jaz: { enabled: true } },
      acp_auth: {
        antigravity: { ready: true, authenticated: true, auth_kind: 'oauth' },
        jaz: {
          ready: true, authenticated: true, auth_kind: 'none', api_key_configured: saved,
          api_key: { source_env: 'JAZ_ACP_GEMINI_API_KEY', target_env: 'GEMINI_API_KEY' },
        },
      },
      acp_options: { antigravity: { supports_auth: true }, jaz: { supports_auth: false } },
    })
  }
  if (pathname === '/v1/acp/agents/antigravity/models') return Response.json({ models: [model] })
  if (pathname === '/v1/acp/agents/jaz/models') {
    return Response.json({ models: [{ ...model, group: 'Antigravity / Gemini', unavailable: saved ? undefined : 'Gemini API key required' }] })
  }
  return Response.json({}, { status: 404 })
}

async function until(read: () => unknown) {
  for (let frame = 0; frame < 200; frame++) {
    if (read()) return
    await new Promise(requestAnimationFrame)
  }
  throw new Error('Timed out waiting for ' + read)
}

const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)
async function openSettings() {
  setExperimentalFeatures(true)
  createRoot(document.body).render(
    <QueryClientProvider client={client}>
      <div className="p-6"><ACPAgentsSettings onOpenProviders={() => {}} /></div>
    </QueryClientProvider>,
  )
  await until(() => field('Expand Jaz'))
  field('Expand Antigravity')!.click()
  field('Expand Jaz')!.click()
  await until(() => field('Gemini API key') && field('Antigravity model')?.disabled === false)
}

async function scenario() {
  await openSettings()
  const key = field('Gemini API key')!
  const locked = field('Jaz model')!.disabled
  const nativeConnected = document.body.textContent?.includes('Connected with your Google AI account')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(key, 'test-key')
  key.dispatchEvent(new Event('input', { bubbles: true }))
  const save = () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Save changes')
  await until(() => save()?.disabled === false)
  save()!.click()
  await until(() => !field('Jaz model')!.disabled && !key.value)
  return { nativeConnected, locked, saved, masked: key.type === 'password', nativeReady: !field('Antigravity model')!.disabled }
}

Object.assign(window, { scenario, openSettings })
