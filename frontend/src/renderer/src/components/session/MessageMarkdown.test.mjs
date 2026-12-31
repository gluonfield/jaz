import { expect, mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

mock.module('@/lib/clientRuntime', () => ({
  DEFAULT_API_BASE_URL: 'http://127.0.0.1:5299',
  clientRuntime: { platform: 'browser', capabilities: { localBackend: false }, defaultApiBaseUrl: () => 'https://jaz.example' },
  backendFetch: (url, init) => globalThis.fetch(url, init),
  backendTransportUrl: (url) => url,
  openExternal: () => {},
}))
mock.module('@/lib/theme', () => ({ useTheme: () => ({ resolved: 'light' }) }))
mock.module('@/lib/appearance', () => ({ useEffectsEnabled: () => false, useInlineDiffs: () => false, useInlineShellCommands: () => false }))
globalThis.localStorage = { getItem: () => null }

mock.module('@/lib/api/skills', () => ({
  skillsQuery: () => ({ queryKey: ['skills'], queryFn: async () => [] }),
}))
mock.module('./mentions', () => ({
  MentionPill: ({ mention }) => createElement('span', null, `${mention.sigil}${mention.name}`),
}))
mock.module('./CodeBlock', () => ({
  CodeBlock: ({ children }) => createElement('pre', null, children),
}))
mock.module('./MessageAttachments', () => ({ MessageAttachments: () => null }))
mock.module('./MessageContexts', () => ({ MessageContexts: () => null }))
mock.module('./ToolCalls', () => ({ ToolCalls: () => null }))

test('only a standalone assistant folder request offers access, never a path or mode from the message', async () => {
  const { MessageMarkdown, UserMessageMarkdown, RenderedMarkdown } = await import('./MessageMarkdown')
  const client = new QueryClient()
  const marker = 'jaz://machine/folders'
  const text = [marker, `\`${marker}\``, `> ${marker}`, `Try ${marker}`, `${marker}?mode=rwd`, `${marker}/tmp`].join('\n\n')
  const render = (view) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(view, { text })))
  const html = render(MessageMarkdown)
  expect(html.match(/aria-label="Folder access"/g)).toHaveLength(1)
  expect(html).toContain('Open this chat in Jaz Desktop')
  expect(html).not.toContain('Save access')
  expect(render(UserMessageMarkdown)).not.toContain('aria-label="Folder access"')
  expect(render(RenderedMarkdown)).not.toContain('aria-label="Folder access"')
  client.clear()
})

test('user bubbles render Markdown, LaTeX, and mentions', async () => {
  const { UserBubble } = await import('./Bubble')
  const html = renderToStaticMarkup(
    createElement(UserBubble, {
      text: '**Bold** with \\(x^2\\) and [$paper](/tmp/SKILL.md).\n\n- one\n- two',
    }),
  )

  expect(html).toContain('<strong>Bold</strong>')
  expect(html).toContain('class="katex"')
  expect(html).toContain('<span>$paper</span>')
  expect(html).toContain('<ul>')
  expect(html).toContain('<li>one</li>')
})

test('Markdown math renders matrices and blocks without inheriting trusted KaTeX options', async () => {
  const { RenderedMarkdown } = await import('./MessageMarkdown')
  Object.defineProperty(Object.prototype, 'trust', { value: true, writable: true, configurable: true })
  try {
    const html = renderToStaticMarkup(createElement(RenderedMarkdown, {
      text: String.raw`Inline \(\begin{pmatrix}a & b \\ c & d\end{pmatrix}\).

\[
\int_0^1 x^2\,dx = \frac{1}{3}
\]

\(\href{https://untrusted.example/}{unsafe}\)`,
    }))
    expect(html).toContain('class="katex-display"')
    expect(html).toContain('<mtable')
    expect(html).toContain('<mfrac>')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('class="katex-error"')
  } finally {
    Reflect.deleteProperty(Object.prototype, 'trust')
  }
})

test('user bubbles keep typed line breaks without preserving block whitespace', async () => {
  const { UserBubble } = await import('./Bubble')
  const html = renderToStaticMarkup(
    createElement(UserBubble, {
      text: '(int(d) for d in "1234")\n[int(d) for d in "1234"]\n{int(d) for d in "1234"}',
    }),
  )

  expect(html).toContain('(int(d) for d in &quot;1234&quot;)<br/>\n[int(d) for d in &quot;1234&quot;]<br/>\n{int(d) for d in &quot;1234&quot;}')
  // Markdown separates blocks with newline text nodes; preserved whitespace paints them as blank lines.
  expect(html).not.toContain('pre-wrap')
})

test('inline links use website favicons and leave file links bare', async () => {
  const { FileReaderLinkProvider, RenderedMarkdown, UserMessageMarkdown } = await import('./MessageMarkdown')
  for (const component of [RenderedMarkdown, UserMessageMarkdown]) {
    const html = renderToStaticMarkup(createElement(FileReaderLinkProvider, { sessionId: 'session-1', onOpen: () => {} },
      createElement(component, {
        text: 'Opened [jaz.chat](https://jaz.chat/docs?section=links) and [app.tsx](/tmp/app.tsx:12).',
      }),
    ))

    expect(html).toContain('href="https://jaz.chat/docs?section=links"')
    expect(html).toContain('src="https://jaz.chat/favicon.ico"')
    expect(html).toContain('alt=""')
    expect(html).not.toContain('<svg')
    expect(html.match(/<img\b/g)).toHaveLength(1)
  }
})

test('bot and plugin mentions keep their targets through link sanitizing', async () => {
  const { MessageMarkdown, UserMessageMarkdown } = await import('./MessageMarkdown')
  for (const component of [MessageMarkdown, UserMessageMarkdown]) {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(component, { text: 'Ask [@Inbox bot](bot:20260930T101500-abcdef12) to use [@Wolfram](plugin:wolfram).' }),
    ))

    expect(html).toContain('<span>@Inbox bot</span>')
    expect(html).toContain('<span>@Wolfram</span>')
  }
})

test('standalone plugin links use the current catalog and actions in chat only', async () => {
  const { MessageMarkdown, RenderedMarkdown, UserMessageMarkdown } = await import('./MessageMarkdown')
  const plugin = (id, name, extra = {}) => ({
    id,
    name: id,
    display_name: name,
    description: `${name} tools`,
    icon: { kind: 'initials', value: name.slice(0, 2) },
    origin: 'builtin',
    installed: true,
    enabled: true,
    auth: { kind: 'oauth', status: 'available', connected: false, multi_account: false },
    ...extra,
  })
  const client = new QueryClient()
  client.setQueryData(['plugins'], {
    plugins: [
      plugin('slack', 'Slack'),
      plugin('wolfram', 'Wolfram', {
        installed: false,
        enabled: false,
        auth: undefined,
        origin: 'marketplace',
        source: { repository: 'example/marketplace', path: 'plugins/wolfram' },
        icon_data_url: 'data:image/png;base64,AA==',
      }),
      plugin('notes', 'Notes', { origin: 'git', auth: undefined }),
      plugin('paused', 'Paused', { enabled: false }),
      plugin('removed', 'Removed', {
        origin: 'git', installed: false, enabled: false, auth: undefined,
        source: { repository: 'example/retired' },
      }),
      plugin('mail', 'Mail', {
        auth: {
          kind: 'oauth',
          status: 'available',
          multi_account: true,
          connected: true,
          accounts: [{ id: 'mail:work', provider: 'mail', account_id: 'august@work.example' }],
        },
      }),
      plugin('tasks', 'Tasks', {
        auth: {
          kind: 'mcp_oauth',
          status: 'available',
          connected: true,
          accounts: [{ id: 'tasks', provider: 'tasks', account_id: 'tasks', account_name: 'Team tasks' }],
        },
      }),
    ],
    sources: [],
  })
  for (const component of [MessageMarkdown, UserMessageMarkdown]) {
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ['/?panel=files'] }),
      routeTree: createRootRoute({ component: () => createElement(component, {
        text: 'jaz://plugin/wolfram\njaz://plugin/notes\njaz://plugin/paused\njaz://plugin/removed\njaz://plugin/wolfram\n\nSlack is not connected.\n\njaz://plugin/slack/connect\n\n[Connect Mail](jaz://connect/mail)\njaz://plugin/tasks/connect\n\nCopy `jaz://connect/slack` or open jaz://connect/slack later.\n\n`jaz://connect/mail`\n\njaz://plugin/unknown/connect',
      }) }),
    })
    await router.load()
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })))
    expect(html).toContain('href="/?panel=files&amp;settings=plugins&amp;plugin=wolfram"')
    expect(html).toContain('src="data:image/png;base64,AA=="')
    expect(html).toMatch(/Notes<\/span>.*?<\/svg>Connected<\/span>/)
    expect(html).toContain('href="/?panel=files&amp;settings=plugins"')
    expect(html.match(/Browse more plugins/g)).toHaveLength(4)
    expect(html).toContain('Slack tools')
    expect(html.match(/>Connect<\/button>/g)).toHaveLength(2)
    expect(html).toContain('>Enable</button>')
    expect(html).toContain('Disabled</span>')
    expect(html).toContain('august@work.example')
    expect(html).toContain('>Add account</button>')
    expect(html).toContain('Team tasks')
    expect(html).toContain('Connected</span>')
    expect(html).toContain('<code>jaz://connect/slack</code>')
    expect(html).toContain('open jaz://connect/slack later.')
    expect(html).toContain('<p><code>jaz://connect/mail</code></p>')
    expect(html).toContain('unknown is unavailable')
    expect(html.match(/jaz:\/\/connect\//g)).toHaveLength(3)
    expect(html).not.toContain('jaz://plugin/')
  }

  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/'] }),
    routeTree: createRootRoute({ component: () => createElement(MessageMarkdown, { text: 'jaz://plugin/slack/connect' }) }),
  })
  await router.load()
  const loading = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(RouterProvider, { router }),
  ))
  expect(loading).toContain('animate-pulse')
  expect(loading).not.toContain('jaz://plugin/slack/connect')

  expect(renderToStaticMarkup(createElement(RenderedMarkdown, { text: 'jaz://plugin/slack/connect' }))).toContain('<p>jaz://plugin/slack/connect</p>')
})

test.each(['user', 'assistant'])('saved %s messages show their timestamp beside Copy and omit unknown dates', async (role) => {
  const { Bubble } = await import('./Bubble')
  const created = '2026-09-10T08:26:13Z'
  for (const created_at of [created, undefined, 'invalid', '0001-01-01T00:00:00Z']) {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(Bubble, {
        message: { seq: 1, role, content: 'Saved reply', blocks: [], created_at },
      }),
    ))

    expect(html).toContain('aria-label="Copy"')
    if (created_at === created) {
      expect(html).toContain(`dateTime="${created}"`)
      expect(html.indexOf('aria-label="Copy"')).toBeLessThan(html.indexOf('<time'))
    } else {
      expect(html).not.toContain('<time')
    }
  }
})

test.each([
  ['/tmp/chart.png', '/tmp/chart.png'],
  ['<C:/My Charts/chart.png>', 'C:/My Charts/chart.png'],
  ['C:%5CCharts%5Cchart.png', 'C:\\Charts\\chart.png'],
  ['</tmp/a #1 & 100%.png>', '/tmp/a #1 & 100%.png'],
  ['file:///tmp/a%20b.png', '/tmp/a b.png'],
  ['plots/chart.svg', 'plots/chart.svg'],
  ['../chart.webp', '../chart.webp'],
])('Markdown image %s addresses the session file without an ambient ticket', async (source, path) => {
  const { apiBaseUrl, setApiBaseUrl, setResourceTicket } = await import('@/lib/api/client')
  const previous = apiBaseUrl()
  setApiBaseUrl('https://jaz.example')
  try {
    setResourceTicket('https://jaz.example', { token: 'test-image-ticket', expires_at: '2030-01-01T00:00:00Z' })
    const { FileReaderLinkProvider, RenderedMarkdown, UserMessageMarkdown, MessageMarkdown } = await import('./MessageMarkdown')
    for (const component of [RenderedMarkdown, UserMessageMarkdown, MessageMarkdown]) {
      const html = renderToStaticMarkup(
        createElement(QueryClientProvider, { client: new QueryClient() },
          createElement(FileReaderLinkProvider, { sessionId: 'session-1', onOpen: () => {} },
            createElement(component, { text: '![Chart](' + source + ')' }),
          ),
        ),
      )
      const url = new URL(html.match(/<img[^>]+src="([^"]+)"/)[1].replaceAll('&amp;', '&'))
      expect(url.origin).toBe('https://jaz.example')
      expect(url.pathname).toBe('/v1/sessions/session-1/file')
      expect(url.searchParams.get('path')).toBe(path)
      expect(url.searchParams.get('raw')).toBe('1')
      expect(url.searchParams.get('key')).toBeNull()
      expect(url.searchParams.get('ticket')).toBeNull()
      expect(html).toContain('Expand image: Chart')
      expect(html).toContain('referrerPolicy="no-referrer"')
    }
  } finally {
    setResourceTicket('https://jaz.example')
    setApiBaseUrl(previous)
  }
})

test('Markdown file images resolve from the document directory', async () => {
  const { FileReaderLinkProvider, RenderedMarkdown } = await import('./MessageMarkdown')
  for (const documentPath of ['/work/docs/readme.md', 'C:\\work\\docs\\readme.md']) {
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(FileReaderLinkProvider, { sessionId: 'session-2', documentPath, onOpen: () => {} },
          createElement(RenderedMarkdown, { text: '![Chart][plot]\n\n[plot]: ../assets/chart.svg' }),
        ),
      ),
    )
    const url = new URL(html.match(/<img[^>]+src="([^"]+)"/)[1].replaceAll('&amp;', '&'))
    expect(url.searchParams.get('path')).toBe(documentPath.replace('readme.md', '../assets/chart.svg'))
  }
})

test('remote and embedded images stay independent of backend credentials', async () => {
  const { markdownImageSource } = await import('@/lib/markdownImages')
  for (const source of ['https://images.example/chart.png?version=2', 'data:image/png;base64,aGVsbG8=']) {
    expect(markdownImageSource(source)).toEqual({ url: source })
  }
  for (const source of ['', '#', 'javascript:alert(1)', 'data:text/html;base64,aGVsbG8=', 'ftp://example.com/chart.png', '%6Aavascript:alert(1)']) {
    expect(markdownImageSource(source)).toBeNull()
  }
})

test('protocol-relative images remain web URLs in the packaged desktop app', async () => {
  const { RenderedMarkdown } = await import('./MessageMarkdown')
  const html = renderToStaticMarkup(createElement(RenderedMarkdown, {
    text: '![Chart](//images.example/chart.png)',
  }))
  const source = html.match(/<img[^>]+src="([^"]+)"/)[1]
  const desktopURL = new URL(source, 'file:///Applications/Jaz.app/Contents/renderer/index.html')
  expect(desktopURL.href).toBe('https://images.example/chart.png')
})

test('the Markdown pipeline rejects unsupported image schemes and unsafe links', async () => {
  const { FileReaderLinkProvider, RenderedMarkdown } = await import('./MessageMarkdown')
  for (const source of ['javascript:alert%281%29', 'data:text/html;base64,aGVsbG8=', 'ftp://example.com/chart.png', 'file://host.example/share/chart.png']) {
    const html = renderToStaticMarkup(
      createElement(FileReaderLinkProvider, { sessionId: 'session-1', onOpen: () => {} },
        createElement(RenderedMarkdown, { text: '![Blocked](' + source + ') [unsafe](javascript:alert%281%29) [/work/report.pdf](file://host.example/share/report.pdf)' }),
      ),
    )
    expect(html).toContain('Blocked — image unavailable')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href=')
    expect(html).not.toContain('role="link"')
  }
})

test('linked images keep their link without nesting interactive controls', async () => {
  const { RenderedMarkdown } = await import('./MessageMarkdown')
  const html = renderToStaticMarkup(createElement(RenderedMarkdown, {
    text: '[![Chart](https://images.example/chart.png)](https://example.com/report)',
  }))
  expect(html).toContain('href="https://example.com/report"')
  expect(html).toContain('target="_blank"')
  expect(html).toContain('src="https://images.example/chart.png"')
  expect(html).not.toContain('<button')
})

test('file references stay plain text where no file reader can open them', async () => {
  const { RenderedMarkdown } = await import('./MessageMarkdown')
  const html = renderToStaticMarkup(createElement(RenderedMarkdown, { text: 'Read [the notes](/NOTES.md).' }))
  expect(html).toContain('Read the notes.')
  expect(html).not.toContain('role="link"')
  expect(html).not.toContain('lucide-file-text')
})

test('chat and document Markdown retain file locations and reject unsafe schemes', async () => {
  const { FileReaderLinkProvider, RenderedMarkdown, UserMessageMarkdown, MessageMarkdown } = await import('./MessageMarkdown')
  const client = new QueryClient()
  for (const component of [RenderedMarkdown, UserMessageMarkdown, MessageMarkdown]) {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(FileReaderLinkProvider, { sessionId: 'locations', documentPath: '/work/notes.md', onOpen: () => {} },
        createElement(component, {
          text: '[BOQ, row 21](<tender/Commercial/BOQ.xlsx#Line level cost -DG!A21>) and [Code](<sample.ts:62>) and [Quote](<notes.md#text=some%20words>) and [PDF](file:///work/Brief%20two.pdf#page=4) and [Unsafe](javascript:alert%281%29).',
        }),
      ),
    ))
    expect(html.match(/role="link"/g)).toHaveLength(4)
    expect(html).toContain('BOQ, row 21</span>')
    expect(html).toContain('Code</span>')
    expect(html).toContain('Quote</span>')
    expect(html).toContain('PDF</span>')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('href="file:')
  }
})

test('standalone Markdown paths and links render document cards with formatted content in chat', async () => {
  const { FileReaderLinkProvider, UserMessageMarkdown, MessageMarkdown } = await import('./MessageMarkdown')
  const { sessionFileQuery } = await import('@/lib/api/sessions')
  const client = new QueryClient()
  const path = '/work/docs/My report.md'
  client.setQueryData(sessionFileQuery('documents', path).queryKey, {
    path, size: 100,
    content: '# Manufacturing report\n\nA **short** answer.\n\n## Routes\n\n- Press\n- Laser\n\n| Route | Cost |\n| --- | --- |\n| Press | £1 |\n\n![Drawing](drawing.svg)',
  })
  for (const component of [MessageMarkdown, UserMessageMarkdown]) {
    for (const text of [path, '[Report](</work/docs/My report.md>)', '[Report](<docs/My report.md>)', '[Report](file:///work/docs/My%20report.md)', 'docs/My report.md', 'docs/My%20report.md']) {
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
        createElement(FileReaderLinkProvider, { sessionId: 'documents', documentPath: '/work/', onOpen: () => {} },
          createElement(component, { text }),
        ),
      ))
      expect(html).toContain('class="markdown-document-card"')
      expect(html).toContain('<h1 id="manufacturing-report">Manufacturing report</h1>')
      expect(html).toContain('<strong>short</strong>')
      expect(html).toContain('<li>Press</li>')
      expect(html).toContain('<td>£1</td>')
      expect(html).toContain('aria-label="Open Manufacturing report"')
      expect(html.match(/Manufacturing report/g)).toHaveLength(2)
      expect(html).not.toContain('Markdown ·')
      expect(html).not.toContain('lucide-arrow-up-right')
      const source = new URL(html.match(/<img[^>]+src="([^"]+)"/)[1].replaceAll('&amp;', '&'))
      expect(source.pathname).toBe('/v1/sessions/documents/file')
      expect(source.searchParams.get('path')).toBe('/work/docs/drawing.svg')
    }
  }
  client.clear()
})

test('bare filenames show cards and unavailable previews keep an open action', async () => {
  const { FileReaderLinkProvider, UserMessageMarkdown } = await import('./MessageMarkdown')
  const { sessionFileQuery } = await import('@/lib/api/sessions')
  for (const state of ['loading', 'binary', 'empty', 'error']) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
    const options = sessionFileQuery('documents', 'report.md')
    if (state === 'binary' || state === 'empty') client.setQueryData(options.queryKey, { path: '/work/report.md', binary: state === 'binary', content: '', size: 0 })
    if (state === 'error') client.getQueryCache().build(client, options).setState({ status: 'error', error: new Error('File missing') })
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(FileReaderLinkProvider, { sessionId: 'documents', onOpen: () => {} },
        createElement(UserMessageMarkdown, { text: 'report.md' }),
      ),
    ))
    expect(html).toContain('aria-label="Open report.md"')
    expect(html).toContain(state === 'loading' ? 'Loading document' : state === 'empty' ? 'Empty document' : 'Preview unavailable')
    client.clear()
  }
  const noContext = renderToStaticMarkup(createElement(UserMessageMarkdown, { text: 'report.md' }))
  expect(noContext).toContain('<p>report.md</p>')
  expect(noContext).not.toContain('markdown-document-card')
})

test('Markdown cards leave prose, code, mentions and document-body links unchanged', async () => {
  const { FileReaderLinkProvider, UserMessageMarkdown, RenderedMarkdown } = await import('./MessageMarkdown')
  const client = new QueryClient()
  for (const text of [
    'Read [the report](/work/report.md).',
    'Read report.md',
    '`/work/report.md`',
    '```text\n/work/report.md\n```',
    '[$notes](/work/SKILL.md)',
    '[Website](https://example.com/report.md)',
    '/work/report.md:12',
    '/work/app.tsx',
  ]) {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(FileReaderLinkProvider, { sessionId: 'documents', onOpen: () => {} },
        createElement(UserMessageMarkdown, { text }),
      ),
    ))
    expect(html).not.toContain('markdown-document-card')
  }
  const body = renderToStaticMarkup(createElement(FileReaderLinkProvider, { sessionId: 'documents', documentPath: '/work/docs/report.md', onOpen: () => {} },
    createElement(RenderedMarkdown, { text: '[Appendix](appendix.md)' }),
  ))
  expect(body).toContain('role="link"')
  expect(body).not.toContain('markdown-document-card')
  client.clear()
})

test('a finished reply is drawn at once and its table columns hold as rows arrive', async () => {
  const { MessageMarkdown } = await import('./MessageMarkdown')
  const render = (text) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(MessageMarkdown, { text }),
  ))
  const table = '**Compare** the `two`:\n\n| Process | Best for |\n| --- | --- |\n| Stamping | Flat parts made in high volume |'
  const html = render(table)
  const columns = (markup) => markup.match(/<colgroup>.*<\/colgroup>/)[0]

  expect(render('42')).toContain('<p>42</p>')
  expect(html).not.toContain('data-reveal')
  expect(html).toContain('<p><strong>Compare</strong> the <code>two</code>:</p>')
  expect(html).toContain('<table class="reply-table"')
  expect(columns(html)).toBe('<colgroup><col style="width:38.46%"/><col style="width:61.54%"/></colgroup>')
  expect(columns(render(table + '\n| Laser | Prototypes and short runs |'))).toBe(columns(html))
  expect(render('| Half |\n| --- |\n| a row with no clos')).toContain('a row with no clos')
})
