import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundle = await build({
  entrypoints: [new URL('./useAppActions.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'lucide-react', '@tanstack/*', '@/components/*', '*/client', '*/clientRuntime', '@/lib/cloudSession'],
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)

// The labels of an app's menu as someone sees it, Delete marked as the danger it is.
function menu(app, { viewer = false, windowKind = 'main' } = {}) {
  const module = { exports: {} }
  // The API client and runtime are only reached when an action runs.
  const transport = new Proxy({ clientRuntime: { windowKind } }, { get: (target, key) => target[key] ?? (() => {}) })
  const mocks = {
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useMutation: () => ({ mutate: () => {} }), useQueryClient: () => ({}) },
    '@tanstack/react-router': { useNavigate: () => () => {}, useParams: () => ({}) },
    '@/components/apps/AppDialogs': {},
    '@/components/apps/AppShareModal': {},
    '@/components/ui/toast': { useToast: () => () => {} },
    '@/lib/cloudSession': { useIsCloudViewer: () => viewer },
  }
  evaluate((name) => /\/client(Runtime)?$/.test(name) ? transport : mocks[name] ?? require(name), module, module.exports)
  const labels = []
  function Probe() {
    for (const action of module.exports.useAppActions().menu(app)) labels.push(action.danger ? `${action.label}!` : action.label)
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  return labels
}

const app = { id: 'a1', title: 'Builds', kind: 'artifact', current_version: 3, can_edit: true }

test('an app\'s menu names each action on its own, and Delete as a danger', () => {
  expect(menu(app)).toEqual(['Rename', 'Add to board', 'Edit a copy in a new chat', 'Version history', 'Delete!'])
  expect(menu({ ...app, current_version: 1 })).toEqual(['Rename', 'Add to board', 'Edit a copy in a new chat', 'Delete!'])
  expect(menu({ ...app, kind: 'board' })).toEqual(['Rename', 'Delete!'])
})

test('only someone who may change an app renames or deletes it, and only from the main window', () => {
  expect(menu({ ...app, can_edit: false })).toEqual(['Add to board', 'Edit a copy in a new chat', 'Version history'])
  expect(menu(app, { viewer: true })).toEqual(['Version history'])
  expect(menu(app, { windowKind: 'app' })).toEqual(['Rename', 'Add to board', 'Edit a copy in a new chat', 'Version history'])
})
