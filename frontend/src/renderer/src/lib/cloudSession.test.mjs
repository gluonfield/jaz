import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundle = await build({
  entrypoints: [new URL('./cloudSession.ts', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', '@tanstack/*', '@/lib/connection', '@/lib/cloudAccount', '@/lib/api/cloudOrg', '@/lib/clientRuntime'],
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)

const me = { id: 'u1', role: 'member' }
const sharing = { public_shares: true }
const local = { mode: 'local', status: 'connected', capabilities: {} }
const workspace = { id: 'w1', url: 'https://cloud.example' }
const signedOut = { status: 'disconnected', activeWorkspaceId: 'local', workspaces: [], capabilities: {} }

// Whether someone with this connection may publish a link to something `owner` owns.
function canShare({ primary = local, attached = signedOut, owner = me.id }) {
  const module = { exports: {} }
  const mocks = {
    '@tanstack/react-query': { useQuery: () => ({}) },
    '@/lib/api/cloudOrg': { orgIdentityQuery: {} },
    '@/lib/clientRuntime': { clientRuntime: {} },
    '@/lib/cloudAccount': { LOCAL_WORKSPACE_ID: 'local', useCloudAccount: () => attached },
    '@/lib/connection': { useConnection: () => primary },
  }
  evaluate((name) => mocks[name] ?? require(name), module, module.exports)
  let allowed
  function Probe() {
    allowed = module.exports.useCanSharePublicly(owner)
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  return allowed
}

const cloudWorkspace = { status: 'connected', activeWorkspaceId: 'w1', workspaces: [workspace], user: me, capabilities: sharing }

test('a public link is offered to the owner in a Cloud workspace that issues them', () => {
  expect(canShare({ attached: cloudWorkspace })).toBe(true)
  expect(canShare({ primary: { mode: 'cloud', status: 'connected', url: workspace.url, user: me, capabilities: sharing } })).toBe(true)
})

test('local work is never offered a public link, even with a Cloud account signed in', () => {
  expect(canShare({})).toBe(false)
  expect(canShare({ attached: { ...cloudWorkspace, activeWorkspaceId: 'local' } })).toBe(false)
})

test('a public link is not offered to other members, to viewers, or by a Cloud without the feature', () => {
  expect(canShare({ attached: cloudWorkspace, owner: 'u2' })).toBe(false)
  expect(canShare({ attached: { ...cloudWorkspace, user: null }, owner: '' })).toBe(false)
  expect(canShare({ attached: { ...cloudWorkspace, user: { ...me, role: 'viewer' } } })).toBe(false)
  expect(canShare({ attached: { ...cloudWorkspace, capabilities: {} } })).toBe(false)
})
