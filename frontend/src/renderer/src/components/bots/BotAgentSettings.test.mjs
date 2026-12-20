import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const query = require('@tanstack/react-query')
const stubbed = [
  '@/components/session/ModelSelect',
  '@/components/ui/Checkbox',
  '@/components/ui/Popover',
  '@/components/ui/Select',
  '@/components/ui/toast',
  '@/lib/api/bots',
  '@/lib/api/plugins',
  '@/lib/cloudSession',
  '@/lib/hooks/useAgentModelCatalog',
]
const bundle = await build({
  entrypoints: [new URL('./BotAgentSettings.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', '@tanstack/react-query', ...stubbed],
})
if (!bundle.success) throw new AggregateError(bundle.logs)
const source = await bundle.outputs[0].text()

const bot = { id: 'prime', name: 'Prime', agent: 'codex', model: 'gpt-6.2-sol', reasoning_effort: 'medium' }

// The bot's model picker as rendered: its props, with saves sent to `save`.
// `useMutation` may stand in for TanStack's to hold a save in one state.
function picker({ save = async () => bot, useMutation = query.useMutation, current = bot, models = [] } = {}) {
  const module = { exports: {} }
  let select
  const stubs = {
    '@tanstack/react-query': { ...query, useMutation },
    '@/components/session/ModelSelect': {
      ModelSelect: (props) => {
        select = props
        return null
      },
    },
    '@/components/ui/Checkbox': { Checkbox: () => null },
    '@/components/ui/Popover': { Popover: ({ trigger }) => trigger },
    '@/components/ui/Select': { Select: () => null },
    '@/components/ui/toast': { useToast: () => () => {} },
    '@/lib/api/bots': { updateBot: (id, input) => save(input) },
    '@/lib/api/plugins': { pluginsQuery: { queryKey: ['plugins'], queryFn: async () => [] } },
    '@/lib/cloudSession': { useIsCloudViewer: () => false },
    '@/lib/hooks/useAgentModelCatalog': {
      useAgentModelCatalog: ({ agent, model, effort }) => ({ agent, agentOptions: [], model, effort, modelSuggestions: models, effortOptions: [], loading: false }),
    },
  }
  new Function('require', 'module', 'exports', source)((name) => stubs[name] ?? require(name), module, module.exports)
  const client = new query.QueryClient()
  client.setQueryData(['bots'], [current])
  const html = renderToStaticMarkup(createElement(query.QueryClientProvider, { client }, createElement(module.exports.BotAgentSettings, { bot: current, working: false })))
  return { ...select, html }
}

async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

test('a save in flight leaves the model picker open for the next pick', () => {
  const saving = () => ({ isPending: true, isError: false, mutate() {} })
  expect(picker({ useMutation: saving }).disabled).toBe(false)
})

test('a bot saves picks one after another, so the last pick is the one kept', async () => {
  const saves = []
  const select = picker({ save: (input) => new Promise((resolve) => saves.push({ input, resolve })) })
  select.onChange({ model: bot.model, effort: 'high' })
  select.onChange({ model: bot.model, effort: 'xhigh' })
  await settle()
  expect(saves.map(({ input }) => input.reasoning_effort)).toEqual(['high'])
  saves[0].resolve({ ...bot, reasoning_effort: 'high' })
  await settle()
  expect(saves.map(({ input }) => input.reasoning_effort)).toEqual(['high', 'xhigh'])
})

test('a withdrawn bot model stays visible and replaceable once the account lists alternatives', () => {
  const current = { ...bot, agent: 'antigravity', model: 'neon-high' }
  expect(picker({ current }).html).not.toContain('unavailable')
  expect(picker({ current, models: [{ value: 'neon', aliases: ['neon-high'] }] }).html).not.toContain('unavailable')
  const select = picker({ current, models: [{ value: 'helium' }] })
  expect(select.html).toContain('unavailable with the current sign-in')
  expect(select.value).toBe('neon-high')
  expect(select.disabled).toBe(false)
})
