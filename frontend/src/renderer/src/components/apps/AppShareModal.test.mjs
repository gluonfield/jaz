import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const query = require('@tanstack/react-query')
const stubbed = [
  '@/components/cloud/access',
  '@/components/share/PublicLinkControl',
  '@/components/ui/Modal',
  '@/components/ui/Select',
  '@/components/ui/toast',
  '@/lib/api/apps',
  '@/lib/api/cloudMembers',
  '@/lib/api/projects',
  '@/lib/cloudSession',
]
const bundle = await build({
  entrypoints: [new URL('./AppShareModal.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', '@tanstack/react-query', ...stubbed],
})
if (!bundle.success) throw new AggregateError(bundle.logs)
const source = await bundle.outputs[0].text()

const app = { id: 'app-1', title: 'Lead times', visibility: 'private', space_id: null, members: [], owner_user_id: 'owner', updated_at: '' }

// The workspace access picker as rendered: its props, with saves sent to `save`.
function accessPicker(save) {
  const module = { exports: {} }
  const selects = {}
  const stubs = {
    '@/components/cloud/access': { ACCESS: { private: { label: 'Only me' }, selected: { label: 'Specific people' }, team: { label: 'Everyone' } } },
    '@/components/share/PublicLinkControl': { PublicLinkControl: () => null },
    '@/components/ui/Modal': { Modal: ({ children }) => children },
    '@/components/ui/Select': {
      Select: (props) => {
        selects[props['aria-label']] = props
        return null
      },
    },
    '@/components/ui/toast': { useToast: () => () => {} },
    '@/lib/api/apps': { hasBundle: () => false, patchApp: (id, input) => save(input) },
    '@/lib/api/cloudMembers': { orgMembersQuery: () => ({ queryKey: ['members'], queryFn: async () => [] }) },
    '@/lib/api/projects': { projectsQuery: { queryKey: ['projects'], queryFn: async () => [] } },
    '@/lib/cloudSession': { useCanSharePublicly: () => false },
  }
  new Function('require', 'module', 'exports', source)((name) => stubs[name] ?? require(name), module, module.exports)
  const client = new query.QueryClient()
  renderToStaticMarkup(createElement(query.QueryClientProvider, { client }, createElement(module.exports.AppShareModal, { app, onClose() {} })))
  return selects['Who in the workspace can open it']
}

async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

test('access changes save one after another, so the last choice is the one kept', async () => {
  const saves = []
  const picker = accessPicker((input) => new Promise((resolve) => saves.push({ input, resolve })))
  picker.onChange('team')
  picker.onChange('private')
  await settle()
  expect(saves.map(({ input }) => input.visibility)).toEqual(['team'])
  saves[0].resolve({ ...app, visibility: 'team' })
  await settle()
  expect(saves.map(({ input }) => input.visibility)).toEqual(['team', 'private'])
})
