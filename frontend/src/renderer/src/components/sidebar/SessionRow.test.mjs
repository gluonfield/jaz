import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const stubs = {
  '@tanstack/react-query': {
    ...require('@tanstack/react-query'),
    useMutation: () => ({ mutate() {} }),
    useQueryClient: () => ({}),
  },
  '@tanstack/react-router': {
    Link: ({ children, className }) => React.createElement('a', { className }, children({ isActive: false })),
  },
  '@/components/sidebar/SidebarScroll': {},
  '@/components/ui/HoverCard': { HoverCard: ({ children }) => children },
  '@/lib/cloudSession': { useIsCloudViewer: () => viewer },
}
const bundle = await build({
  entrypoints: [new URL('./SessionRow.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'lucide-react', 'motion/react', ...Object.keys(stubs)],
  define: { 'import.meta.env': '{}' },
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const mod = { exports: {} }
new Function('require', 'module', 'exports', await bundle.outputs[0].text())((name) => stubs[name] ?? require(name), mod, mod.exports)
const { SessionRow } = mod.exports
let viewer = false

function row(session, props = {}) {
  const at = '2026-12-08T09:00:00Z'
  return renderToStaticMarkup(React.createElement(SessionRow, {
    session: { id: 'thread', slug: 'thread', title: 'Thread', status: 'idle', runtime: 'acp', created_at: at, updated_at: at, ...session },
    reserveIconSpace: false,
    ...props,
  }))
}

// What the row shows after its title, left to right.
function trailing(html) {
  return [...html.matchAll(/role="img"[^>]*aria-label="([^"]+)"|<kbd[^>]*>(.*?)<\/kbd>|<button[^>]*aria-label="([^"]+)"/g)]
    .map((match) => match[1] ?? match[3] ?? match[2].replace(/<[^>]+>/g, ''))
}

const actions = ['Pin thread', 'Archive thread']
const onThisMachine = { backend: 'cloud', runtime_ref: { type: 'acp', agent: 'codex', execution_mode: 'local_acp' } }

test('only a thread that runs in Jaz Cloud carries an execution icon', () => {
  expect(trailing(row({ backend: 'cloud' }))).toEqual(['Cloud thread', ...actions])
  expect(trailing(row({ backend: 'cloud', unread: true }))).toEqual(['Cloud thread', 'Unread reply', ...actions])
  expect(trailing(row({ ...onThisMachine, status: 'running' }))).toEqual(['Running', ...actions])
  expect(trailing(row(onThisMachine))).toEqual(actions)
  expect(trailing(row({ backend: 'local', status: 'error' }))).toEqual(['Failed', ...actions])
  expect(trailing(row({ backend: 'local' }))).toEqual(actions)
})

test('a held shortcut shows its badge alone, and rows past the ninth keep their indicators', () => {
  const session = { backend: 'cloud', unread: true }
  expect(trailing(row(session, { shortcutMode: true, shortcutIndex: 3 }))).toEqual(['⌘3'])
  expect(trailing(row(session, { shortcutMode: true }))).toEqual(['Cloud thread', 'Unread reply'])
})

test('a Cloud viewer sees the indicators without pin or archive', () => {
  viewer = true
  try {
    expect(trailing(row({ backend: 'cloud', unread: true }))).toEqual(['Cloud thread', 'Unread reply'])
    expect(trailing(row({ backend: 'local' }))).toEqual(actions)
  } finally {
    viewer = false
  }
})
