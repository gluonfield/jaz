import { expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { ApiError } from '@/lib/api/response'

const require = createRequire(import.meta.url)
const query = require('@tanstack/react-query')
const stubbed = [
  '@tanstack/react-router',
  '@tiptap/react',
  '@/components/ui/Button',
  '@/components/ui/Modal',
  '@/lib/api/bots',
  '@/lib/api/response',
  '@/lib/cloudSession',
  '@/lib/savedMarkdown',
  './markdownKit',
]
const bundle = await build({
  entrypoints: [new URL('./BotFileEditor.tsx', import.meta.url).pathname],
  target: 'browser',
  format: 'cjs',
  external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', '@tanstack/react-query', ...stubbed],
})
if (!bundle.success) throw new AggregateError(bundle.logs)
const source = await bundle.outputs[0].text()

const bot = { id: 'gimli', name: 'Gimli' }
const file = { name: 'BOTS.md', label: 'Instructions', content: 'Sign every report.', version: 'v1' }

// The editor as the person meets it: `type` edits the document, `close` asks
// to leave, which saves first, and `shown` is what the modal then displays.
function editing(saveBotFile) {
  const module = { exports: {} }
  const editor = { markdown: file.content }
  let options
  let modal
  let closed = false
  const stubs = {
    '@tanstack/react-router': { useBlocker: () => {} },
    '@tiptap/react': {
      EditorContent: () => null,
      useEditor: (given) => {
        options = given
        return editor
      },
      useEditorState: () => ({}),
    },
    '@/components/ui/Button': { Button: ({ children }) => createElement('button', null, children) },
    '@/components/ui/Modal': {
      Modal: (props) => {
        modal = props
        return null
      },
    },
    '@/lib/api/bots': { botFilesQuery: (id) => ({ queryKey: ['bots', id, 'files'], queryFn: async () => [file] }), saveBotFile },
    '@/lib/api/response': { ApiError },
    '@/lib/cloudSession': { useIsCloudViewer: () => false },
    '@/lib/savedMarkdown': { savedMarkdown: (view) => view.markdown },
    './markdownKit': { markdownKit: () => [] },
  }
  new Function('require', 'module', 'exports', source)((name) => stubs[name] ?? require(name), module, module.exports)
  const client = new query.QueryClient()
  client.setQueryData(['bots', bot.id, 'files'], [file])
  const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: { addEventListener() {} }, addEventListener() {} })
  const element = createElement(module.exports.BotFileEditor, { bot, name: file.name, onClose: () => (closed = true) })
  flushSync(() => root.render(createElement(query.QueryClientProvider, { client }, element)))
  return {
    type: (markdown) => {
      editor.markdown = markdown
      options.onUpdate({ editor })
    },
    close: async () => {
      await modal.onClose()
      await new Promise(setImmediate)
      return closed
    },
    shown: () => renderToStaticMarkup(createElement('div', null, modal.headerAccessory, modal.footer)),
    // React's scheduler runs on an immediate and query notifications on a zero
    // timer. Both read window, so both drain before the test puts it back.
    done: async () => {
      root.unmount()
      client.clear()
      await new Promise(setImmediate)
      await new Promise((resolve) => setTimeout(resolve))
    },
  }
}

test('a save the server refuses shows its reason until an edit is accepted', async () => {
  const original = globalThis.window
  globalThis.window = { addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, setTimeout: () => 0, clearTimeout() {}, confirm: () => false }
  const limit = 'Instructions can hold up to 256 KB'
  const writes = []
  const view = editing(async (botId, name, content, version) => {
    writes.push({ content, version })
    if (content.length > 20) throw new ApiError(400, limit, { error: limit })
    if (content === 'offline') throw new TypeError('fetch failed')
    return { ...file, content, version: 'v2' }
  })
  try {
    view.type('Sign every report as Gimli.')
    expect(await view.close()).toBe(false)
    expect(view.shown()).toContain('Couldn&#x27;t save')
    expect(view.shown()).toContain(limit)

    view.type('offline')
    expect(await view.close()).toBe(false)
    expect(view.shown()).toContain('Couldn&#x27;t save')
    expect(view.shown()).not.toContain(limit)

    view.type('Sign reports.')
    expect(await view.close()).toBe(true)
    expect(view.shown()).not.toContain(limit)
    expect(writes).toEqual([
      { content: 'Sign every report as Gimli.', version: 'v1' },
      { content: 'offline', version: 'v1' },
      { content: 'Sign reports.', version: 'v1' },
    ])
  } finally {
    await view.done()
    globalThis.window = original
  }
})
