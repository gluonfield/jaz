import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { AgentModelControls, useNewThreadControls } from '@/components/session/useNewThreadControls'
import type { AgentSettings, ModelCatalogEntry } from '@/lib/api/types'
import { NEW_SESSION_AGENT_KEY, NEW_SESSION_MODELS_KEY } from '@/lib/newSessionConfig'
import { keys } from '@/lib/query/keys'

// The composer's real picker on Antigravity, whose catalog lists each model's
// levels but no default, as the backend reports `agy models`.
const model = (value: string, label: string, efforts: string[]): ModelCatalogEntry => ({
  value,
  label,
  aliases: efforts.map((effort) => `${value}-${effort}`),
  reasoning: { status: 'ready', scope: 'agent', efforts },
})
const models = [
  model('gemini-4-carbon', 'Gemini Carbon', ['low', 'medium', 'high']),
  model('gemini-4-neon', 'Gemini Neon', ['low', 'medium', 'high', 'xhigh']),
]

window.fetch = async (input) => {
  const { pathname } = new URL(String(input))
  if (pathname === '/.well-known/jaz-server') return Response.json({ ok: true, mode: 'local', auth: 'none' })
  if (pathname === '/v1/acp/agents/antigravity/models') return Response.json({ models })
  return Response.json({}, { status: 404 })
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  for (let tries = 0; tries < 600; tries++) {
    const value = read()
    if (value) return value
    await frame()
  }
  throw new Error(`timed out waiting for ${read}`)
}

const trigger = () => document.querySelector<HTMLButtonElement>('[aria-label^="Model:"]')
const slider = () => document.querySelector<HTMLInputElement>('input[type="range"]')

// Opens the picker over a saved pick, with the effort saved for the agent in Settings.
async function scene(saved: { model: string; effort: string }, agentEffort: string) {
  localStorage.setItem(NEW_SESSION_AGENT_KEY, 'antigravity')
  localStorage.setItem(NEW_SESSION_MODELS_KEY, JSON.stringify({ 'antigravity/': saved }))
  const settings: AgentSettings = {
    agents: ['antigravity'],
    providers: [],
    acp: { antigravity: { enabled: true, model: 'gemini-4-neon', reasoning_effort: agentEffort } },
    acp_options: { antigravity: { supports_auth: true, reasoning_efforts: [] } },
    acp_auth: { antigravity: { authenticated: true, ready: true, api_key_configured: false, login_command_available: false } },
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(keys.agentSettings, settings)
  let controls: ReturnType<typeof useNewThreadControls>
  function Composer() {
    controls = useNewThreadControls()
    return <AgentModelControls controls={controls} placement="below" />
  }
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  const root = createRoot(host)
  root.render(<QueryClientProvider client={client}><Composer /></QueryClientProvider>)
  await until(() => controls?.modelSuggestions.length)
  trigger()!.click()
  await until(slider)

  // What the open picker shows, and the model and effort a send starts with.
  const read = async () => {
    await frame()
    await frame()
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished))
    const { model, reasoning_effort } = controls.sessionConfig()
    return {
      shown: trigger()!.getAttribute('aria-label')!.split(', ')[1],
      stops: Number(slider()!.max) + 1,
      stop: getComputedStyle(document.querySelector('[data-effort-thumb]')!).opacity === '0' ? null : slider()!.valueAsNumber,
      starts: [model, reasoning_effort].join(' '),
    }
  }
  const pick = async (label: string) => {
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent === label)
    row!.click()
    return read()
  }
  const slide = async (stop: number) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider(), String(stop))
    slider()!.dispatchEvent(new Event('input', { bubbles: true }))
    return read()
  }
  return { read, pick, slide, close: () => root.unmount() }
}

Object.assign(window, {
  scenario: async () => {
    const neon = await scene({ model: 'gemini-4-neon', effort: 'xhigh' }, 'medium')
    const saved = await neon.read()
    const switched = await neon.pick('Gemini Carbon')
    const chosen = await neon.slide(2)
    neon.close()
    const dropped = await scene({ model: 'gemini-4-carbon', effort: 'xhigh' }, 'medium')
    const fallback = await dropped.read()
    dropped.close()
    const unset = await scene({ model: 'gemini-4-carbon', effort: 'xhigh' }, '')
    const unknown = await unset.read()
    const set = await unset.slide(1)
    unset.close()
    const unusable = await scene({ model: 'gemini-4-carbon', effort: '' }, 'xhigh')
    const cleared = await unusable.read()
    unusable.close()
    return { saved, switched, chosen, fallback, unknown, set, cleared }
  },
})
