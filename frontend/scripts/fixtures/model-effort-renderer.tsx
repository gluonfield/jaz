import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { GeneralSettings } from '@/components/settings/GeneralSettings'
import { createRoot } from 'react-dom/client'
import { AgentModelControls, useNewThreadControls } from '@/components/session/useNewThreadControls'
import type { AgentSettings, ModelCatalogEntry } from '@/lib/api/types'
import { NEW_SESSION_AGENT_KEY, NEW_SESSION_MODELS_KEY } from '@/lib/newSessionConfig'
import { useAgentModelCatalog } from '@/lib/hooks/useAgentModelCatalog'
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

let nativeError = ''
let jazCatalog: { models: ModelCatalogEntry[]; default_model: string }

window.fetch = async (input) => {
  const { pathname } = new URL(String(input))
  if (pathname === '/.well-known/jaz-server') return Response.json({ ok: true, mode: 'local', auth: 'none' })
  if (pathname === '/v1/acp/agents/jaz/models') return Response.json(jazCatalog)
  if (pathname === '/v1/acp/agents/antigravity/models') {
    return nativeError ? Response.json({ error: nativeError }, { status: 502 }) : Response.json({ models })
  }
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

const trigger = () => document.querySelector<HTMLButtonElement>('[aria-label^="Model:"]')!
const slider = () => document.querySelector<HTMLInputElement>('input[type="range"]')!
const root = createRoot(document.body)
let opened = 0
let controls: ReturnType<typeof useNewThreadControls> | undefined

function Composer() {
  controls = useNewThreadControls()
  return <AgentModelControls controls={controls} placement="below" />
}

// Opens the picker over a saved pick, with the effort saved for the agent in Settings.
async function openPicker(saved: { model: string; effort: string } | null, agentEffort: string, error = '') {
  nativeError = error
  localStorage.setItem(NEW_SESSION_AGENT_KEY, 'antigravity')
  localStorage.setItem(NEW_SESSION_MODELS_KEY, JSON.stringify({ 'antigravity/': saved }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData<AgentSettings>(keys.agentSettings, {
    agents: ['antigravity'],
    providers: [],
    acp: { antigravity: { enabled: true, model: 'gemini-4-neon-high', reasoning_effort: agentEffort } },
    acp_options: { antigravity: { supports_auth: true, reasoning_efforts: [] } },
    acp_auth: { antigravity: { authenticated: true, ready: true, api_key_configured: false, login_command_available: false } },
  })
  controls = undefined
  root.render(<QueryClientProvider key={++opened} client={client}><Composer /></QueryClientProvider>)
  await until(() => controls?.modelSuggestions.length || (error && controls?.modelError && !controls.modelsLoading))
  trigger().click()
  await until(() => document.querySelector('[role="dialog"] [role="status"], [role="menuitemradio"]'))
  if (!slider()) {
    return { message: document.querySelector('[role="dialog"] [role="status"]')?.textContent, blocked: Boolean(controls!.modelError) }
  }
  return read()
}

// What the open picker shows, and the model and effort a send starts with.
async function read() {
  await frame()
  await frame()
  await Promise.allSettled(document.getAnimations().map((animation) => animation.finished))
  if (controls!.modelError) throw new Error(controls!.modelError)
  const { model, reasoning_effort } = controls!.sessionConfig()
  return {
    shown: trigger().getAttribute('aria-label')!.split(', ')[1],
    stops: Number(slider().max) + 1,
    stop: getComputedStyle(document.querySelector('[data-effort-thumb]')!).opacity === '0' ? null : slider().valueAsNumber,
    starts: [model, reasoning_effort].join(' '),
  }
}

function centre(element: Element) {
  const { x, y, width, height } = element.getBoundingClientRect()
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}

// Where a person would click a model's row or one of the slider's stops.
const row = (label: string) => centre([...document.querySelectorAll('[role="menuitemradio"]')].find((item) => item.textContent === label)!)
const stop = (index: number) => centre([...slider().parentElement!.querySelectorAll('span:not([data-effort-thumb])')][index])

let botCatalog: ReturnType<typeof useAgentModelCatalog>
function SavedBot() {
  botCatalog = useAgentModelCatalog({ agent: 'jaz', model: 'first' })
  return null
}

async function renderPicker(catalog: typeof jazCatalog, savedModel = '') {
  jazCatalog = catalog
  localStorage.setItem(NEW_SESSION_AGENT_KEY, 'jaz')
  localStorage.setItem(NEW_SESSION_MODELS_KEY, JSON.stringify({ 'jaz/': savedModel ? { model: savedModel, effort: '' } : null }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const agents = ['antigravity', 'codex', 'jaz']
  client.setQueryData(keys.agentSettings, {
    agents,
    acp: {
      antigravity: { enabled: true, model: models[1].value },
      codex: { enabled: true },
      jaz: { enabled: true },
    },
    acp_auth: Object.fromEntries(agents.map((agent) => [agent, { ready: true }])),
  })
  controls = undefined
  root.render(
    <QueryClientProvider key={++opened} client={client}>
      <div className="mx-auto max-w-lg p-6">
        <GeneralSettings />
        <SavedBot />
        <div className="mt-6 flex justify-end"><Composer /></div>
      </div>
    </QueryClientProvider>,
  )
  await until(() => controls?.modelSuggestions.length)
  trigger().click()
  await until(() => document.querySelector('[role="tab"]'))
  return pickerState()
}

function pickerState() {
  return {
    botAgents: botCatalog.agentOptions.map((option) => option.value),
    botModels: botCatalog.modelSuggestions.map((model) => model.value),
    tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.ariaLabel),
    agent: controls!.sessionConfig().agent,
    blocked: controls!.modelError,
  }
}

async function toggleExperimental() {
  document.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Experimental features"]')!.click()
  await frame()
  await until(() => controls?.modelSuggestions.length)
  if (trigger().getAttribute('aria-expanded') !== 'true') trigger().click()
  await until(() => document.querySelector('[role="tab"]'))
  return pickerState()
}

Object.assign(window, { openPicker, read, row, stop, renderPicker, toggleExperimental, selection: () => controls!.sessionConfig() })
