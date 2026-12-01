import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as sections from './sections'

const bundle = await build({
  entrypoints: [new URL('./SettingsOverlay.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'motion/react', 'lucide-react', '@/*', './*'],
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)
const stub = (name) => () => createElement('section', null, name)

function renderAgents(hasCloud) {
  const module = { exports: {} }
  const mocks = {
    'motion/react': {
      AnimatePresence: ({ children }) => children,
      motion: { div: ({ children, className }) => createElement('div', { className }, children) },
      useReducedMotion: () => true,
    },
    './sections': sections,
    './ACPAgentsSettings': { ACPAgentsSettings: stub('local-acp') },
    './CloudACPSettings': { CloudACPSettings: stub('cloud-acp') },
    './SettingsNav': { SettingsNav: () => null },
    '@/lib/hooks/useIsMobile': { useIsMobile: () => false },
    '@/lib/dom/escapeLayers': { createEscapeLayerID: () => 'settings' },
    '@/lib/cloudSession': { useHasCloud: () => hasCloud, useIsCloudOnly: () => false, useIsCloudAdmin: () => false },
  }
  evaluate((name) => mocks[name] ?? (name.startsWith('@/') || name.startsWith('./') ? {} : require(name)), module, module.exports)
  return renderToStaticMarkup(
    createElement(module.exports.SettingsOverlay, { open: true, section: 'agents', onSectionChange: () => {}, onClose: () => {} }),
  )
}

test('Desktop Agents (ACP) settings show only the active workspace’s agents', () => {
  const cloud = renderAgents(true)
  expect(cloud).toContain('cloud-acp')
  expect(cloud).not.toContain('local-acp')

  const local = renderAgents(false)
  expect(local).toContain('local-acp')
  expect(local).not.toContain('cloud-acp')
})
