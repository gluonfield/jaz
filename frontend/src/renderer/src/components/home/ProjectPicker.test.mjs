import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundle = await build({
  entrypoints: [new URL('./ProjectPicker.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: [
    'react',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    'lucide-react',
    '@/components/projects/ProjectModal',
    '@/components/ui/Popover',
  ],
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)

const elements = (node) => (React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(elements)] : [])

// Mounts the picker with state that survives between renders, so a click can
// be followed by a second render.
function mountPicker(props) {
  const states = []
  let stateCall = 0
  let rows = []
  let trigger
  let modal
  const mod = { exports: {} }
  evaluate((name) => {
    if (name === 'react') {
      return {
        ...React,
        useState: (initial) => {
          const idx = stateCall++
          if (!(idx in states)) states[idx] = initial
          return [states[idx], (next) => {
            states[idx] = typeof next === 'function' ? next(states[idx]) : next
          }]
        },
      }
    }
    if (name === '@/components/projects/ProjectModal') {
      return {
        ProjectModal: (modalProps) => {
          modal = modalProps
          return React.createElement('div', { 'data-space-modal': '' })
        },
      }
    }
    if (name === '@/components/ui/Popover') {
      return {
        MenuRow: ({ role, selected, onClick, children }) => {
          rows.push({ label: renderToStaticMarkup(children), onClick })
          return React.createElement('button', { role, 'aria-checked': selected }, children)
        },
        Popover: ({ open, trigger: button, children }) => {
          trigger = button
          return React.createElement(React.Fragment, null, button, open ? children : null)
        },
      }
    }
    return require(name)
  }, mod, mod.exports)

  const render = () => {
    stateCall = 0
    rows = []
    modal = undefined
    return renderToStaticMarkup(React.createElement(mod.exports.ProjectPicker, props))
  }
  render()
  return {
    render,
    modal: () => modal,
    press: (label) => {
      elements(trigger).find((element) => element.props['aria-label']?.startsWith(label)).props.onClick()
      return render()
    },
    click: (label) => {
      rows.find((row) => row.label.includes(label)).onClick()
      return render()
    },
  }
}

test('a project created from the menu becomes the thread project', () => {
  const changes = []
  const picker = mountPicker({
    value: '',
    projects: [{ id: 'space-1', name: 'jaz' }],
    onChange: (spaceId) => changes.push(spaceId),
  })
  picker.press('Project:')
  const html = picker.click('New project')
  expect(html).toContain('data-space-modal')
  expect(html).not.toContain('role="menu"')
  expect(picker.modal().project).toBeUndefined()

  picker.modal().onCreated({ id: 'space-2', name: 'Launch' })
  picker.modal().onClose()
  expect(changes).toEqual(['space-2'])
  expect(picker.render()).not.toContain('data-space-modal')
})

test('a selected project can be cleared from the pill without opening the menu', () => {
  const changes = []
  const projects = [{ id: 'space-1', name: 'jaz' }]
  const picker = mountPicker({ value: 'space-1', projects, onChange: (spaceId) => changes.push(spaceId) })
  const html = picker.press('No project')
  expect(changes).toEqual([''])
  expect(html).not.toContain('role="menu"')
  expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s)
  expect(mountPicker({ value: '', projects, onChange: () => {} }).render()).not.toContain('aria-label="No project"')
  expect(mountPicker({ value: 'space-1', projects, disabled: true, onChange: () => {} }).render()).not.toContain('aria-label="No project"')
})
