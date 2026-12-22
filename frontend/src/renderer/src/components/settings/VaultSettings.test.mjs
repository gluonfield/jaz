import { build } from 'bun'
import { expect, test } from 'bun:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundle = await build({
  entrypoints: [new URL('./VaultSettings.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  packages: 'external',
  plugins: [{
    name: 'externalize-view-boundaries',
    setup(builder) {
      builder.onResolve({ filter: /^@\// }, ({ path }) => ({ path, external: true }))
    },
  }],
})
if (!bundle.success) throw new AggregateError(bundle.logs)
const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)
const item = { id: 'card', kind: 'card', label: 'Travel card', origins: ['https://merchant.example'] }

function render(active) {
  const module = { exports: {} }
  const container = ({ children }) => React.createElement('div', null, children)
  evaluate((name) => {
    if (name === '@tanstack/react-query') return {
      useQuery: () => ({ isSuccess: true, data: [item] }),
      useQueryClient: () => ({ invalidateQueries() {} }),
      useMutation: () => ({ isPending: false }),
    }
    if (name === '@/lib/cloudSession') return { useCloudSession: () => ({ active }) }
    if (name === '@/lib/cloudWorkspaceDisplay') return { activeCloudWorkspace: () => active ? { id: 'cloud' } : null }
    if (name === '@/lib/api/vault') return { vaultItemsQuery: () => ({}) }
    if (name === '@/lib/query/keys') return { keys: { vaultRoot: [] } }
    if (name === '@/components/ui/toast') return { useToast: () => () => {} }
    if (name === '@/components/ui/Button' || name === '@/components/ui/IconButton') return new Proxy({}, { get: () => ({ children, ...props }) => React.createElement('button', props, children) })
    if (name.startsWith('@/components/')) return new Proxy({}, { get: () => container })
    return require(name)
  }, module, module.exports)
  return renderToStaticMarkup(React.createElement(module.exports.VaultSettings))
}

test('site revocation is offered only for Local Vault while Cloud retains its card controls', () => {
  const local = render(false)
  const cloud = render(true)
  expect(local).toContain('Approved sites')
  expect(local).toContain('Revoke')
  expect(cloud).not.toContain('Revoke')
  for (const html of [local, cloud]) {
    expect(html).toContain('Travel card')
    expect(html).toContain('Add')
    expect(html).toContain('Delete Travel card')
  }
})
