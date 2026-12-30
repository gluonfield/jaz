import { expect, spyOn, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
const fixtureWindow = { addEventListener: () => {} }
const previousWindow = globalThis.window
const previousStorage = globalThis.localStorage
globalThis.localStorage ??= { getItem: () => null, removeItem: () => {} }
globalThis.window ??= fixtureWindow
const { NewTabPage } = await import('@/components/session/NewTabPage')
const { threadPanelItems } = await import('@/components/session/threadPanelItems')
const { appsQuery } = await import('@/lib/api/apps')
globalThis.window = previousWindow
globalThis.localStorage = previousStorage

const session = { id: 'current', runtime_ref: { cwd: '/workspace' } }
const app = (id, title, source_thread_id, status = 'active') => ({ id, title, source_thread_id, status, updated_at: '2026-11-28T08:00:00Z' })
const event = (extra) => ({ session_id: session.id, at: '2026-11-28T08:00:00Z', ...extra })
const page = (nodes = []) => ({ id: 'sketches', name: 'Sketches', nodes, edges: [], files: {}, components: {} })

test('the New tab requests and caches apps by thread and renders only the matching records', async () => {
  const apps = [
    app('policy', 'Policy dashboard', 'other-thread'),
    app('global', 'Workspace app'),
    app('deleted', 'Deleted app', session.id, 'deleting'),
    { ...app('preview', 'Current preview', session.id), in_library: false },
    { ...app('foreign', 'Foreign preview', 'other-thread'), in_library: false },
  ]
  const events = [event({
    session_id: 'other-thread',
    type: 'artifact',
    artifact: { kind: 'artifact', artifact: { title: 'Foreign widget', widget_code: '<svg />' } },
  })]
  const requests = []
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const params = new URL(url).searchParams
    requests.push([...params.entries()])
    return Response.json({ apps })
  })
  const client = new QueryClient()
  const render = (session) => {
    const currentWindow = globalThis.window
    globalThis.window ??= fixtureWindow
    try {
      return renderToStaticMarkup(createElement(QueryClientProvider, { client },
        createElement(NewTabPage, { session, events, messages: [], readCanvas: false }),
      ))
    } finally {
      globalThis.window = currentWindow
    }
  }
  try {
    await client.fetchQuery(appsQuery({ scope: 'mine', sourceThreadId: 'other-thread' }))
    await client.fetchQuery(appsQuery({ scope: 'mine', sourceThreadId: session.id }))
    await client.fetchQuery(appsQuery({ scope: 'all' }))
    expect(requests).toEqual([
      [['scope', 'mine'], ['source_thread_id', 'other-thread']],
      [['scope', 'mine'], ['source_thread_id', session.id]],
      [['scope', 'all']],
    ])

    const html = render(session)
    expect(html).toContain('Current preview')
    expect(html).toContain('Workspace app')
    expect(html).not.toContain('Foreign preview')
    expect(html).not.toContain('Deleted app')
    for (const label of ['Files', 'Browser', 'Terminal', 'Code diff']) expect(html).toContain(`>${label}</span>`)
    const otherThread = render({ id: 'other-thread' })
    expect(otherThread).toContain('Policy dashboard')
    expect(otherThread).not.toContain('Foreign widget')
  } finally {
    client.clear()
    fetch.mockRestore()
  }
})

test('current thread material keeps its correct panel targets and deduplicates repeated references', () => {
  const linkedAppId = 'l'.repeat(26)
  const inputs = {
    session,
    messages: [{ role: 'assistant', content: [
      '[Yield](<reports/Q4.PPTX#page=2>)',
      '[Launch plan](<docs/Launch plan.md#text=Ship%20date>)',
      '[/fake/Caption.md](<docs/Actual.md>)',
      '[Revenue chart](?page=sketches&item=chart)',
      '[Missing chart](?page=sketches&item=gone)',
      `[Linked app](/apps/${linkedAppId})`,
      '[Other board](/sessions/other-thread?page=sketches&item=chart)',
      '`[Example](docs/never.md)`',
      '```md\n/fake/Nope.md\n```',
    ].join('\n\n'), blocks: [
      { type: 'tool', name: 'show_widget', input_json: JSON.stringify({ title: 'Preview', html: '<svg />' }) },
      { type: 'tool', name: 'create_artifact', result: JSON.stringify({ app_id: 'published', title: 'Published report', kind: 'document' }) },
      { type: 'tool', name: 'publish_app', result: JSON.stringify({ app_id: 'legacy', title: 'Saved before the rename', kind: 'artifact' }) },
    ] }],
    events: [
      event({ type: 'artifact', artifact: { kind: 'artifact', artifact: { title: 'Preview', widget_code: '<svg />' } } }),
      event({ type: 'acp_tool', acp: { id: session.id, tool_calls: [
        { tool_name: 'create_artifact', raw_output: { draft_id: 'pending', bundle_sha256: 'hash', title: 'Needs approval' } },
        { tool_name: 'show_widget', status: 'completed', raw_input: { title: 'Inline only', html: '<svg />' } },
      ] } }),
    ],
    apps: [app('published', 'Published report', session.id), app('saved', 'Saved from preview', session.id)],
    canvas: { pages: [page([{ id: 'chart', type: 'text', text: 'Revenue' }])] },
  }
  const items = threadPanelItems(inputs)
  expect(items.map(({ label }) => label).sort()).toEqual([
    '/fake/Caption.md', 'Launch plan', 'Linked app', 'Published report', 'Revenue chart', 'Saved before the rename', 'Saved from preview', 'Sketches', 'Yield',
  ])
  const tabs = Object.fromEntries(items.map(({ label, tab }) => [label, tab]))
  expect(tabs.Yield).toEqual({ kind: 'file', file: { path: '/workspace/reports/Q4.PPTX', location: { page: 2 } } })
  expect(tabs['Launch plan']).toEqual({ kind: 'file', file: { path: '/workspace/docs/Launch plan.md', location: { text: 'Ship date' } } })
  expect(tabs['/fake/Caption.md']).toEqual({ kind: 'file', file: { path: '/workspace/docs/Actual.md' } })
  expect(tabs['Revenue chart']).toMatchObject({ kind: 'canvas', target: { page: 'sketches', item: 'chart' } })
  expect(tabs['Linked app']).toMatchObject({ kind: 'published-app', app: { id: linkedAppId } })
  expect(tabs['Published report']).toMatchObject({ kind: 'published-app', app: { id: 'published' } })
  expect(tabs['Saved before the rename']).toMatchObject({ kind: 'published-app', app: { id: 'legacy' } })
  expect(threadPanelItems({ ...inputs, session: { ...session, runtime_ref: { artifact_surface: 'canvas' } } }).some(({ tab }) => tab.kind === 'canvas')).toBe(false)
})

test('thread material reads the same after an editor has registered its Markdown syntax', () => {
  new MarkdownManager({ extensions: [StarterKit] })
  const content = [
    '1. Quit the old instance and open the signed bundle:',
    '   ```sh',
    '   open /workspace/dist/App.app',
    '   ```',
    '2. Read /workspace/notes.md',
  ].join('\n')
  expect(threadPanelItems({ session, messages: [{ role: 'assistant', content }], events: [] }).map(({ id }) => id)).toEqual(['file:/workspace/notes.md'])
})
