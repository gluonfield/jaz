import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundle = await build({
  entrypoints: [new URL('./ExecutionLocationPicker.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', '@/components/ui/Popover'],
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)
const mod = { exports: {} }
evaluate((name) => name === '@/components/ui/Popover' ? {
  MenuRow: ({ role, selected, disabled, trailing, onClick, children }) =>
    React.createElement('button', { role, 'aria-checked': selected, disabled, onClick }, children, trailing),
  Popover: ({ trigger, children }) => React.createElement(React.Fragment, null, trigger, children),
} : require(name), mod, mod.exports)

const { ExecutionLocationPicker } = mod.exports

function renderPicker(props) {
  return renderToStaticMarkup(React.createElement(ExecutionLocationPicker, {
    location: 'cloud',
    localAvailable: true,
    machines: [],
    onChange: () => {},
    ...props,
  }))
}

// The opening tag of the menu row whose text is `name`, or else contains it.
function row(html, name) {
  const rows = (html.match(/<button role="menuitem(?:radio)?"[^>]*>.*?<\/button>/g) ?? [])
    .map((item) => ({ tag: item.match(/^<button[^>]*>/)[0], text: item.replace(/<[^>]+>/g, '') }))
  return (rows.find((item) => item.text === name) ?? rows.find((item) => item.text.includes(name)))?.tag
}

const environment = (id, name, visibility) => ({
  id, name, visibility, owner_user_id: 'u1', can_edit: true, published_version: 1, repos: [], updated_at: '',
})

test('a workspace without environments offers this machine and Cloud', () => {
  const html = renderPicker({ location: 'local' })
  expect(html).toContain('aria-label="Work in: This machine"')
  expect(row(html, 'This machine')).toContain('aria-checked="true"')
  expect(row(html, 'Cloud')).toContain('aria-checked="false"')
  expect(html).not.toContain('Create environment')
})

test('peer tools remain visible when the Cloud workspace supports only Cloud execution', () => {
  const html = renderPicker({
    localAvailable: false,
    machines: [{ device_id: 'workstation', display_name: 'Workstation' }],
  })
  expect(row(html, 'Cloud')).toContain('aria-checked="true"')
  expect(html).not.toContain('This machine')
  expect(html).toContain('aria-label="Machines available to Cloud tools"')
  expect(html).toMatch(/<li[^>]*>Workstation<\/li>/)
  expect(html).not.toMatch(/<button[^>]*>Workstation<\/button>/)
  expect(renderPicker({ localAvailable: false })).not.toContain('aria-haspopup')
})

const choices = (current, items = []) => ({ items, current, onCreate: () => {}, onManage: () => {} })

test('Cloud opens its environments beside the menu, with their management', () => {
  const api = environment('api', 'API services', 'org')
  const mine = environment('mine', 'My sandbox', 'only_me')
  const project = { ...environment('project', 'Launch sandbox', 'space'), space_id: 's1' }
  const other = { ...environment('other', 'Other project sandbox', 'space'), space_id: 's2' }
  const html = renderPicker({
    environments: {
      ...choices({ environment: api, picksRepos: false }, [api, mine, project, other]),
      space: { id: 's1', name: 'Launch', visibility: 'team' },
    },
  })
  expect(html).toContain('aria-label="Work in: Cloud, API services"')
  expect(row(html, 'This machine')).toContain('aria-checked="false"')
  expect(row(html, 'Default environment')).toContain('aria-checked="false"')
  expect(row(html, 'API services')).toContain('aria-checked="true"')
  expect(row(html, 'My sandbox')).toContain('aria-checked="false"')
  expect(row(html, 'My sandbox')).not.toContain('disabled')
  expect(row(html, 'Launch sandbox')).toContain('aria-checked="false"')
  expect(row(html, 'Launch sandbox')).not.toContain('disabled')
  expect(row(html, 'Other project sandbox')).toContain('disabled=""')
  expect(row(html, 'Create environment')).toContain('role="menuitem"')
  expect(row(html, 'Manage environments')).toContain('role="menuitem"')
})

test('a thread on this machine keeps the environments behind the Cloud row', () => {
  const html = renderPicker({ location: 'local', environments: choices({ picksRepos: true }) })
  expect(html).toContain('aria-label="Work in: This machine"')
  expect(row(html, 'Cloud')).toContain('role="menuitem"')
  expect(html).not.toContain('Create environment')
})

test('without this machine the menu is the environments, Default chosen when none applies', () => {
  const html = renderPicker({ localAvailable: false, environments: choices({ picksRepos: true }) })
  expect(html).toContain('aria-label="Work in: Cloud, Default environment"')
  expect(html).not.toContain('Cloud environments')
  expect(row(html, 'Default environment')).toContain('aria-checked="true"')
})
