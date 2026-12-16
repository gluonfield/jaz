import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRequire } from 'node:module'

const bundle = await build({
  entrypoints: [new URL('./FileActions.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'lucide-react', '@tanstack/*', '@/components/ui/Popover', '@/components/ui/IconButton', '@/components/ui/toast', '@/components/apps/useSavedApp', '@/lib/*'],
})
if (!bundle.success) throw new AggregateError(bundle.logs)

const evaluate = new Function('require', 'module', 'exports', 'globalThis', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)

// A file's menu as it opens: its lines in order, a caption in brackets and a
// danger marked, and a way to choose a row. saved is what the thread saved.
function menu({ app, saved, reveal = false, cloudRunId } = {}) {
  const module = { exports: {} }
  const chosen = []
  const handlers = []
  const mocks = {
    '@tanstack/react-query': { useQuery: ({ enabled }) => ({ data: enabled && reveal }) },
    '@/components/ui/Popover': {
      Popover: ({ trigger, children }) => createElement(Fragment, null, trigger, children),
      MenuRow: ({ role, disabled, onClick, children }) => {
        handlers.push(onClick)
        return createElement('button', { role, disabled }, children)
      },
    },
    '@/components/ui/IconButton': { IconButton: () => null },
    '@/components/ui/toast': { useToast: () => () => {} },
    '@/components/apps/useSavedApp': {
      useSavedApp: () => ({ pending: false, save: (made) => chosen.push(['save', made]), remove: () => chosen.push(['remove']), ...saved }),
    },
    '@/lib/api/client': { apiBaseUrl: () => 'http://127.0.0.1:5299' },
    '@/lib/api/sessions': { effectiveCloudRunId: (_id, runId) => runId, sessionFileDownloadUrl: () => '' },
    '@/lib/clipboard': { writeClipboard: async () => true },
  }
  const fileActions = { canReveal: async () => reveal }
  evaluate((name) => mocks[name] ?? require(name), module, module.exports, { window: { jaz: { fileActions } } })
  const html = renderToStaticMarkup(createElement(module.exports.FileActions, { sessionId: 's1', path: '/work/report.md', app, cloudRunId }))
  const lines = []
  const disabled = []
  const rows = []
  for (const [, attributes, row, caption] of html.matchAll(/<button role="menuitem"([^>]*)>(.*?)<\/button>|<p aria-hidden="true"[^>]*>(.*?)<\/p>/g)) {
    if (caption !== undefined) {
      lines.push(`(${caption.replace(/<[^>]+>/g, '')})`)
      continue
    }
    const label = row.replace(/<[^>]+>/g, '')
    rows.push(label)
    lines.push(row.includes('text-danger') ? `${label}!` : label)
    if (attributes.includes('disabled')) disabled.push(label)
  }
  return { html, lines, disabled, chosen, choose: (label) => handlers[rows.indexOf(label)]() }
}

function report() {
  const made = { title: 'Report', kind: 'document', entry: 'index.md', markdown: '# Report' }
  const read = []
  const bundle = () => {
    read.push(made)
    return made
  }
  return { read, made, app: { sourceKey: '/work/report.md', bundle } }
}

test('a file\'s menu copies its path, opens its folder where it can, and downloads it', () => {
  expect(menu().lines).toEqual(['Copy path', 'Download file'])
  expect(menu({ reveal: true }).lines).toEqual(['Copy path', 'Open folder', 'Download file'])
  expect(menu({ reveal: true, cloudRunId: 'run_1' }).lines).toEqual(['Copy path', 'Download file'])
})

test('a document not yet an app is saved as one from the end of its menu, as it reads then', () => {
  const { read, made, app } = report()
  const opened = menu({ app })
  expect(opened.lines).toEqual(['Copy path', 'Download file', 'Save as artifact'])
  expect(read).toEqual([])
  opened.choose('Save as artifact')
  expect(opened.chosen).toEqual([['save', made]])
})

test('a document already an app says so, and updates or removes that app', () => {
  const { made, app } = report()
  const opened = menu({ app, saved: { app: { id: 'a1' } } })
  expect(opened.lines).toEqual(['Copy path', 'Download file', '(Saved as artifact)', 'Update artifact', 'Remove from Artifacts!'])
  opened.choose('Update artifact')
  opened.choose('Remove from Artifacts')
  expect(opened.chosen).toEqual([['save', made], ['remove']])
  expect(menu({ app, saved: { app: { id: 'a1' }, pending: true } }).disabled).toEqual(['Update artifact', 'Remove from Artifacts'])
})
