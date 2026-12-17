import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query')
const { RouterProvider, createMemoryHistory, createRootRoute, createRouter } = require('@tanstack/react-router')

const otherMentions = ['@/components/acp/AgentAvatar', '@/components/bots/BotAvatar', '@/lib/api/bots', '@/lib/api/sessions', '@/lib/api/skills']
const bundle = await build({
  entrypoints: [new URL('./mentions.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'lucide-react', 'motion/react', '@tanstack/react-query', '@tanstack/react-router', ...otherMentions],
  define: { 'import.meta.env': '{}', 'document.body': 'null' },
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const mod = { exports: {} }
// Server rendering has no document, so the closed popover's portal renders nothing.
const stubs = {
  'react-dom': { createPortal: () => null },
  '@/components/acp/AgentAvatar': { AgentAvatar: () => null },
  '@/lib/api/sessions': { sessionQuery: (id) => ({ queryKey: ['session', id], queryFn: () => new Promise(() => {}) }) },
}
new Function('require', 'module', 'exports', await bundle.outputs[0].text())((name) => stubs[name] ?? (otherMentions.includes(name) ? {} : require(name)), mod, mod.exports)
const { MentionText } = mod.exports

const ICON = 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E'
const wolfram = { id: 'wolfram', name: 'wolfram', display_name: 'Wolfram', description: 'Compute answers', icon: { kind: 'data', value: ICON }, installed: true, enabled: true }

async function sent(text, sessions = {}) {
  const client = new QueryClient()
  client.setQueryData(['plugins'], { plugins: [wolfram], sources: [] })
  for (const [id, session] of Object.entries(sessions)) client.setQueryData(['session', id], session)
  const router = createRouter({
    routeTree: createRootRoute({ component: () => React.createElement(MentionText, { text }) }),
    history: createMemoryHistory({ initialEntries: ['/?panel=files'] }),
  })
  await router.load()
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, React.createElement(RouterProvider, { router })))
}

test('a sent plugin mention shows the plugin icon and name and opens its page in Plugins', async () => {
  const html = await sent('[@Wolfram](plugin:wolfram) do integral')

  expect(html).toContain('href="/?panel=files&amp;settings=plugins&amp;plugin=wolfram"')
  expect(html).toMatch(/<a [^>]*><span aria-hidden="true" [^>]*style="mask-image:url\(&quot;data:image[^"]*"><\/span><span[^>]*>Wolfram<\/span><\/a><span> do integral<\/span>/)
})

test('a mention of a plugin that is no longer installed keeps its name and still opens Plugins', async () => {
  const html = await sent('[@Higgsfield](plugin:higgsfield)')

  expect(html).toContain('href="/?panel=files&amp;settings=plugins&amp;plugin=higgsfield"')
  expect(html).toMatch(/<a [^>]*><span[^>]*>Higgsfield<\/span><\/a>/)
})

test('a thread mention becomes a thread pill for local and Cloud thread IDs alike', async () => {
  for (const id of ['20261103T162049-e6f75d4c', '30a04515-9a27-4436-9fa8-35a94be1ca52']) {
    const html = await sent(`[@Old title](${id})`, { [id]: { title: 'Quarterly plan' } })

    expect(html).toMatch(new RegExp(`<button type="button" title="${id}"[^>]*><span[^>]*>Quarterly plan</span></button>`))
  }
})
