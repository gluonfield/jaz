import { afterEach, expect, test } from 'bun:test'
import { build } from 'bun'
import { createRequire } from 'node:module'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { invalidateSessionTurnQueries } from '@/lib/query/invalidate'

const bundle = await build({
  entrypoints: ['cloud-run-files-fixture'],
  target: 'browser',
  // Background connection discovery would reset the test server during a file read.
  external: ['@/lib/connection'],
  format: 'cjs',
  define: { 'import.meta.env': '{}' },
  plugins: [{
    name: 'cloud-run-files-fixture',
    setup(builder) {
      builder.onResolve({ filter: /^cloud-run-files-fixture$/ }, () => ({ path: 'entry', namespace: 'fixture' }))
      builder.onResolve({ filter: /^\//, namespace: 'fixture' }, (args) => ({ path: args.path, namespace: 'file' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: [
          `export * from ${JSON.stringify(new URL('./cloudUploads.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./cloudThreads.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./sessions.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('./client.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../markdownImages.ts', import.meta.url).pathname)}`,
          `export { isCloudViewerRole } from ${JSON.stringify(new URL('../cloudSession.ts', import.meta.url).pathname)}`,
          `export * from ${JSON.stringify(new URL('../../components/loops/loopDraft.ts', import.meta.url).pathname)}`,
        ].join('\n'),
        loader: 'ts',
      }))
    },
  }],
})
if (!bundle.success) {
  throw new AggregateError(bundle.logs)
}
const evaluate = new Function('require', 'module', 'exports', await bundle.outputs[0].text())
const require = createRequire(import.meta.url)
const originals = new Map()

function replace(name, value) {
  if (!originals.has(name)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  }
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

afterEach(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor)
    } else {
      delete globalThis[name]
    }
  }
  originals.clear()
})

function fixture() {
  const stored = new Map()
  const loc = new URL('https://cloud.jaz.example/')
  replace('window', {
    location: {
      href: loc.href,
      origin: loc.origin,
      pathname: loc.pathname,
      search: loc.search,
      hash: loc.hash,
    },
    history: { state: null, replaceState() {} },
    addEventListener() {},
  })
  replace('navigator', { platform: 'MacIntel' })
  replace('localStorage', {
    getItem(key) {
      return stored.has(key) ? stored.get(key) : null
    },
    setItem(key, value) {
      stored.set(key, String(value))
    },
    removeItem(key) {
      stored.delete(key)
    },
  })

  const mod = { exports: {} }
  evaluate((id) => id === '@/lib/connection' ? {} : require(id), mod, mod.exports)
  const api = mod.exports
  api.setApiBaseUrl('https://cloud.jaz.example')
  api.setApiServerMode('cloud')
  api.setApiAuthToken('https://cloud.jaz.example', 'cloud-jwt', {
    token: 'rt_signed_abc',
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  })
  return api
}

test('an open document preview that raced Cloud storage recovers when the turn settles', async () => {
  const api = fixture()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let saved = false
  replace('fetch', async () => saved ? new Response('# Ready') : new Response('missing', { status: 404 }))
  const preview = new QueryObserver(client, api.sessionFileQuery('thread', '/workspace/report.md', 'run'))
  const stop = preview.subscribe(() => {})
  try {
    await preview.refetch()
    expect(preview.getCurrentResult().isError).toBe(true)
    saved = true
    invalidateSessionTurnQueries(client, 'other', true)
    expect(preview.getCurrentResult().isFetching).toBe(false)
    invalidateSessionTurnQueries(client, 'thread', true)
    expect(preview.getCurrentResult().isFetching).toBe(true)
    await preview.getCurrentQuery().promise
    expect(preview.getCurrentResult().data?.content).toBe('# Ready')
  } finally {
    stop()
    client.clear()
  }
})

test('an in-flight file read from before the Cloud commit cannot overwrite the new preview', async () => {
  const api = fixture()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const stale = Promise.withResolvers()
  const started = Promise.withResolvers()
  replace('fetch', () => {
    started.resolve()
    return stale.promise
  })
  const preview = new QueryObserver(client, api.sessionFileQuery('thread', '/workspace/brief.md', 'run'))
  const stop = preview.subscribe(() => {})
  try {
    await started.promise
    replace('fetch', async () => new Response('# Committed'))
    invalidateSessionTurnQueries(client, 'thread', true)
    stale.resolve(new Response('missing', { status: 404 }))
    await preview.getCurrentQuery().promise
    expect(preview.getCurrentResult().data?.content).toBe('# Committed')
  } finally {
    stop()
    client.clear()
  }
})

test('Cloud run file helpers normalize workspace paths, use ticket auth with credentials omit, and route session file APIs', async () => {
  const api = fixture()
  const requests = []
  replace('fetch', async (url, init = {}) => {
    const parsed = new URL(String(url))
    requests.push({
      pathname: parsed.pathname,
      ticket: parsed.searchParams.get('ticket'),
      credentials: init.credentials,
      auth: init.headers ? new Headers(init.headers).get('Authorization') : null,
    })
    if (parsed.pathname === '/v1/runs/run_99/files/docs/report.md') {
      return new Response('# Cloud Report\n\nReady.', {
        status: 200,
        headers: { 'Content-Type': 'text/markdown', ETag: '"etag-md-1"' },
      })
    }
    if (parsed.pathname === '/v1/runs/run_99/files/assets/chart.bin') {
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]), {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      })
    }
    return new Response('not found', { status: 404 })
  })

  expect(api.normalizeCloudRunRelpath('/workspace/docs/report.md')).toBe('docs/report.md')
  expect(api.normalizeCloudRunRelpath('file:///workspace/docs/report.md#heading')).toBe('docs/report.md')
  expect(api.normalizeCloudRunRelpath('./docs/../docs/report.md')).toBe('docs/report.md')
  expect(() => api.normalizeCloudRunRelpath('../etc/passwd')).toThrow('invalid file path')

  const doc = await api.readSessionFile('thr_99', '/workspace/docs/report.md', undefined, 'run_99')
  expect(doc).toEqual({
    path: 'docs/report.md',
    relative_path: 'docs/report.md',
    size: 22,
    binary: false,
    truncated: false,
    content: '# Cloud Report\n\nReady.',
    version: '"etag-md-1"',
    read_only: true,
  })

  const bin = await api.readSessionFile('thr_99', 'assets/chart.bin', undefined, 'run_99')
  expect(bin.binary).toBe(true)
  expect(bin.content).toBeUndefined()
  expect(bin.read_only).toBe(true)

  const bytes = await api.sessionFileBytes('thr_99', 'assets/chart.bin', undefined, 'run_99')
  expect(new Uint8Array(bytes)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))

  expect(requests).toEqual([
    { pathname: '/v1/runs/run_99/files/docs/report.md', ticket: 'rt_signed_abc', credentials: 'omit', auth: null },
    { pathname: '/v1/runs/run_99/files/assets/chart.bin', ticket: 'rt_signed_abc', credentials: 'omit', auth: null },
    { pathname: '/v1/runs/run_99/files/assets/chart.bin', ticket: 'rt_signed_abc', credentials: 'omit', auth: null },
  ])

  expect(api.sessionFileRawUrl('thr_99', '/workspace/assets/chart.png', 'run_99')).toBe(
    'https://cloud.jaz.example/v1/runs/run_99/files/assets/chart.png?ticket=rt_signed_abc',
  )
  expect(api.sessionFileRawUrl('thr_99', { path: '/workspace/clip.mp4', inputId: 'original' }, 'run_99')).toBe(
    'https://cloud.jaz.example/v1/runs/run_99/files/clip.mp4?input_id=original&ticket=rt_signed_abc',
  )
  const { resolveFileLink } = await import('@shared/fileReader')
  const ref = resolveFileLink('file:///workspace/docs/Cost%20%23%3F%20plan.xlsx#Sheet%202!B7:D9')
  expect(ref.location).toEqual({ sheet: 'Sheet 2', range: 'B7:D9' })
  expect(api.sessionFileRawUrl('thr_99', ref.path, 'run_99')).toBe(
    'https://cloud.jaz.example/v1/runs/run_99/files/docs/Cost%20%23%3F%20plan.xlsx?ticket=rt_signed_abc',
  )
  expect(await api.sessionFileDownloadUrl('thr_99', '/workspace/docs/report.md', 'run_99')).toBe(
    'https://cloud.jaz.example/v1/runs/run_99/files/docs/report.md?download=1&ticket=rt_signed_abc',
  )
  // Attached Desktop mode (local server mode) still routes Cloud sessions to /v1/runs/{runId}/files/...
  api.setApiServerMode('local')
  expect(api.sessionCloudRunId({ id: 'thr_1', backend: 'cloud', run_id: 'run_1' })).toBe('run_1')
  expect(api.sessionCloudRunId({ id: 'loc_1', backend: 'local' })).toBeUndefined()
  expect(api.sessionFileRawUrl('thr_1', '/workspace/out.png', 'run_1')).toBe(
    'https://cloud.jaz.example/v1/runs/run_1/files/out.png?ticket=rt_signed_abc',
  )
  expect(api.sessionFileRawUrl('loc_1', '/tmp/local.png')).toContain('/v1/sessions/loc_1/file?')
})

test('local file downloads mint a grant for the selected path using bearer auth', async () => {
  const api = fixture()
  api.setApiServerMode('local')
  const requests = []
  replace('fetch', async (input, init) => {
    requests.push([new URL(input), init])
    return Response.json({ token: 'ag_file_grant' })
  })
  const path = 'docs/report #1.html'
  const download = new URL(await api.sessionFileDownloadUrl('thread_1', path))
  expect(requests).toHaveLength(1)
  const [[request, init]] = requests
  expect(request.origin).toBe(download.origin)
  expect(request.pathname).toBe('/v1/sessions/thread_1/file/grant')
  expect(request.searchParams.get('path')).toBe(path)
  expect(init.method).toBe('POST')
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer cloud-jwt')
  expect(download.pathname).toBe('/v1/sessions/thread_1/file')
  expect(Object.fromEntries(download.searchParams)).toEqual({
    path, raw: '1', download: '1', grant: 'ag_file_grant',
  })
})

test('Cloud run file fetch falls back to authenticated apiFetch when resource ticket is expired or rejected', async () => {
  const api = fixture()
  const seen = []
  replace('fetch', async (url, init = {}) => {
    const parsed = new URL(String(url))
    const auth = init.headers ? new Headers(init.headers).get('Authorization') : null
    seen.push({ ticket: parsed.searchParams.get('ticket'), auth })
    if (parsed.searchParams.get('ticket') === 'rt_revoked') {
      return new Response('{"error":"ticket expired"}', { status: 401 })
    }
    return new Response('ok', { status: 200 })
  })

  // Expired ticket skips query auth and goes straight to Bearer apiFetch.
  api.setResourceTicket('https://cloud.jaz.example', {
    token: 'rt_expired',
    expires_at: new Date(Date.now() - 60_000).toISOString(),
  })
  const expiredDoc = await api.readCloudRunFile('run_1', 'notes.md')
  expect(expiredDoc.content).toBe('ok')

  // Active ticket that gets a 401 falls back cleanly to Bearer apiFetch.
  api.setResourceTicket('https://cloud.jaz.example', {
    token: 'rt_revoked',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  })
  const revokedDoc = await api.readCloudRunFile('run_1', 'notes.md')
  expect(revokedDoc.content).toBe('ok')

  expect(seen).toEqual([
    { ticket: null, auth: 'Bearer cloud-jwt' },
    { ticket: 'rt_revoked', auth: null },
    { ticket: null, auth: 'Bearer cloud-jwt' },
  ])
})

test('resolveCloudModelSelection, loopDraftToInput, and isCloudViewerRole handle Cloud-only profiles and RBAC', () => {
  const api = fixture()
  const profiles = [
    {
      profile_id: 'openai-org',
      provider: 'codex_oauth',
      display_name: 'Codex Org',
      agent: 'codex',
      default_model: 'gpt-6.1-sol',
      default_effort: 'high',
      models: [
        { value: 'gpt-6.1-sol', label: 'gpt-6.1-sol', reasoning: { efforts: ['low', 'medium', 'high'], default_effort: 'high', status: 'ready' } },
        { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', reasoning: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'medium', status: 'ready' } },
      ],
    },
    {
      profile_id: 'vertex-org',
      provider: 'vertex',
      display_name: 'Vertex AI',
      agent: 'gemini',
      default_model: 'google/gemini-4-hydrogen',
      default_effort: 'medium',
      models: [
        { value: 'google/gemini-4-hydrogen', label: 'gemini-4-hydrogen', reasoning: { efforts: ['low', 'medium', 'high'], default_effort: 'medium', status: 'ready' } },
      ],
    },
  ]

  const resolved = api.resolveCloudModelSelection(profiles, { profileId: 'vertex-org', effort: 'unsupported' })
  expect(resolved.profileId).toBe('vertex-org')
  expect(resolved.model).toBe('google/gemini-4-hydrogen')
  expect(resolved.effort).toBe('medium')
  expect(resolved.agents).toEqual(['openai-org', 'vertex-org'])

  const astra = { profileId: 'openai-org', model: 'gpt-6.3-astra' }
  expect(api.resolveCloudModelSelection(profiles, astra).effort).toBe('medium')
  expect(api.resolveCloudModelSelection(profiles, { ...astra, effort: 'max' }).effort).toBe('max')

  const byAgent = api.resolveCloudModelSelection(profiles, { agent: 'gemini' })
  expect(byAgent.profileId).toBe('vertex-org')

  const draft = {
    ...api.emptyLoopDraft(['b1']),
    prompt: 'Check status',
    runtime: 'vertex-org',
    provider: 'vertex-org',
    model: 'google/gemini-4-hydrogen',
    reasoningEffort: 'high',
  }
  const input = api.loopDraftToInput(draft, undefined, profiles)
  expect(input).toMatchObject({
    prompt: 'Check status',
    runtime: 'acp',
    acp_agent: 'gemini',
    model_provider: 'vertex-org',
    model: 'google/gemini-4-hydrogen',
    reasoning_effort: 'high',
    board_ids: ['b1'],
  })

  expect(api.isCloudViewerRole('viewer')).toBe(true)
  expect(api.isCloudViewerRole(' VIEWER ')).toBe(true)
  expect(api.isCloudViewerRole('member')).toBe(false)
  expect(api.isCloudViewerRole('admin')).toBe(false)
  expect(api.isCloudViewerRole(undefined)).toBe(false)
})

test('readCloudRunFile sends Range bytes=0-1048576, parses 206 Content-Range totals, and handles 416 empty files', async () => {
  const api = fixture()
  const ranges = []
  replace('fetch', async (url, init = {}) => {
    const parsed = new URL(String(url))
    const headers = new Headers(init.headers)
    ranges.push({ pathname: parsed.pathname, range: headers.get('Range') })
    if (parsed.pathname === '/v1/runs/run_big/files/models/large.glb') {
      const sample = new Uint8Array(1024 * 1024 + 1)
      sample[0] = 0x67
      sample[4] = 0x00
      return new Response(sample, {
        status: 206,
        headers: {
          'Content-Type': 'model/gltf-binary',
          'Content-Range': 'bytes 0-1048576/196083712',
          ETag: '"glb-etag-1"',
        },
      })
    }
    if (parsed.pathname === '/v1/runs/run_big/files/empty.txt') {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': 'bytes */0', ETag: '"empty-etag"' },
      })
    }
    if (parsed.pathname === '/v1/runs/run_big/files/utf8.md') {
      // Split a 3-byte UTF-8 em-dash (0xE2 0x80 0x94) right across the 1 MiB truncation boundary.
      const sample = new Uint8Array(1024 * 1024 + 1)
      sample.fill(0x61)
      sample[1024 * 1024 - 1] = 0xe2
      sample[1024 * 1024] = 0x80
      return new Response(sample, {
        status: 206,
        headers: {
          'Content-Type': 'text/markdown',
          'Content-Range': 'bytes 0-1048576/2097152',
        },
      })
    }
    return new Response('not found', { status: 404 })
  })

  const big = await api.readCloudRunFile('run_big', 'models/large.glb')
  expect(big).toEqual({
    path: 'models/large.glb',
    relative_path: 'models/large.glb',
    size: 196083712,
    binary: true,
    truncated: true,
    version: '"glb-etag-1"',
    read_only: true,
  })

  const empty = await api.readCloudRunFile('run_big', 'empty.txt')
  expect(empty).toEqual({
    path: 'empty.txt',
    relative_path: 'empty.txt',
    size: 0,
    binary: false,
    truncated: false,
    content: '',
    version: '"empty-etag"',
    read_only: true,
  })

  const utf8 = await api.readCloudRunFile('run_big', 'utf8.md')
  expect(utf8.binary).toBe(false)
  expect(utf8.truncated).toBe(true)
  expect(utf8.size).toBe(2097152)
  expect(utf8.content?.length).toBe(1024 * 1024 - 1)

  expect(ranges).toEqual([
    { pathname: '/v1/runs/run_big/files/models/large.glb', range: 'bytes=0-1048576' },
    { pathname: '/v1/runs/run_big/files/empty.txt', range: 'bytes=0-1048576' },
    { pathname: '/v1/runs/run_big/files/utf8.md', range: 'bytes=0-1048576' },
  ])
})

test('grantSessionAsset routes Local and Cloud asset grants and computes active plugin asset origins', async () => {
  const api = fixture()
  const calls = []
  replace('fetch', async (url, init = {}) => {
    const parsed = new URL(String(url))
    calls.push({ method: init.method, url: parsed.toString(), body: init.body })
    if (parsed.pathname === '/v1/runs/run_77/assets/grant') {
      return new Response(JSON.stringify({
        url: 'https://storage.googleapis.com/jaz-bucket/obj?X-Goog-Signature=abc',
        size: 196083712,
        content_type: 'model/gltf-binary',
        etag: '"gcs-1"',
        expires_at: '2026-11-25T16:00:00Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (parsed.pathname === '/v1/sessions/loc_77/assets/grant') {
      return new Response(JSON.stringify({
        url: 'http://127.0.0.1:5299/v1/sessions/loc_77/assets/outputs/part.glb?grant=ag_test.sig',
        size: 4096,
        content_type: 'model/gltf-binary',
        etag: '"loc-1"',
        expires_at: '2026-11-25T16:00:00Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  })

  const cloudGrant = await api.grantSessionAsset('thr_77', 'outputs/assembly.glb', undefined, 'run_77')
  expect(cloudGrant).toEqual({
    url: 'https://storage.googleapis.com/jaz-bucket/obj?X-Goog-Signature=abc',
    size: 196083712,
    contentType: 'model/gltf-binary',
    etag: '"gcs-1"',
    expiresAt: '2026-11-25T16:00:00Z',
  })
  expect(api.activePluginAssetOrigin('run_77')).toBe('https://storage.googleapis.com')

  api.setApiServerMode('local')
  api.setApiBaseUrl('http://127.0.0.1:5299')
  const localGrant = await api.grantSessionAsset('loc_77', 'outputs/part.glb')
  expect(localGrant).toEqual({
    url: 'http://127.0.0.1:5299/v1/sessions/loc_77/assets/outputs/part.glb?grant=ag_test.sig',
    size: 4096,
    contentType: 'model/gltf-binary',
    etag: '"loc-1"',
    expiresAt: '2026-11-25T16:00:00Z',
  })
  expect(api.activePluginAssetOrigin()).toBe('http://127.0.0.1:5299')
  expect(calls).toHaveLength(2)
})

test('a versioned file read probes a single byte and fetches the full Cloud object only after it changes', async () => {
  const api = fixture()
  const ranges = []
  let etag = '"first"'
  replace('fetch', async (url, init) => {
    expect(new URL(url).pathname).toBe('/v1/runs/run_99/files/quarterly.pptx')
    const range = new Headers(init.headers).get('Range')
    ranges.push(range)
    return new Response(range ? 'P' : 'PK-data', { status: range ? 206 : 200, headers: { ETag: etag } })
  })
  const read = version => api.sessionFileUpdate('thread', '/workspace/quarterly.pptx', { cloudRunId: 'run_99', version, maxBytes: 7 })
  const first = await read()
  expect(first.version).toBe(etag)
  expect(await read(first.version)).toBeNull()
  etag = '"second"'
  const changed = await read(first.version)
  expect(changed.version).toBe(etag)
  expect(new TextDecoder().decode(changed.bytes)).toBe('PK-data')
  expect(ranges).toEqual([null, 'bytes=0-0', 'bytes=0-0', null])
})

test('file updates without an ETag detect same-length replacements and skip identical bytes', async () => {
  const api = fixture()
  let file = 'PK-A'
  replace('fetch', async () => new Response(file))
  const read = version => api.sessionFileUpdate('thread', 'slides.pptx', { cloudRunId: 'run_99', version, maxBytes: 4 })
  const first = await read()
  expect(await read(first.version)).toBeNull()
  file = 'PK-B'
  const changed = await read(first.version)
  expect(new TextDecoder().decode(changed.bytes)).toBe(file)
})

test('a file with no content length stops streaming at the preview limit', async () => {
  const api = fixture()
  let cancelled = false
  let chunks = 0
  replace('fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(4))
      if (++chunks === 10) controller.close()
    },
    cancel() {
      cancelled = true
    },
  })))
  await expect(api.sessionFileUpdate('thread', 'slides.pptx', { cloudRunId: 'run_99', maxBytes: 5 })).rejects.toThrow('too large')
  expect(cancelled).toBe(true)
})

test('an HTML attachment reads the full signed object instead of the text preview range', async () => {
  const api = fixture()
  const path = '/workspace/reports/page.HTM'
  const html = new Blob(['<!doctype html><!--', 'x'.repeat(2 << 20), '--><p>End</p>'])
  replace('fetch', async (url, init) => {
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/v1/runs/run/files/reports/page.HTM')
    expect(parsed.searchParams.get('ticket')).toBe('rt_signed_abc')
    expect(parsed.searchParams.get('input_id')).toBe('original')
    expect(new Headers(init.headers).has('Range')).toBe(false)
    return new Response(html, { headers: { 'Content-Type': 'application/octet-stream' } })
  })
  const client = new QueryClient()
  const page = await client.fetchQuery(api.sessionHTMLFileQuery('thread', { path, inputId: 'original' }, 'run'))
  expect(page.path).toBe('reports/page.HTM')
  expect(await page.blob.slice(-10).text()).toBe('<p>End</p>')

  replace('fetch', async () => new Response(html.slice(0, 256), { status: 206, headers: { 'Content-Range': `bytes 0-255/${html.size}` } }))
  await expect(client.fetchQuery(api.sessionHTMLFileQuery('thread', path, 'run'))).rejects.toThrow('incomplete HTML')
  replace('fetch', async () => new Response('binary\0file'))
  expect(await client.fetchQuery(api.sessionHTMLFileQuery('thread', path, 'run'))).toBeNull()
})

test('media grants scope playback to one file, including same-path Cloud uploads', async () => {
  const api = fixture()
  const client = new QueryClient()
  const name = 'Track #1.MP3'
  replace('fetch', async (url, init) => {
    const request = new URL(url)
    expect(init.method).toBe('POST')
    expect(init.headers.get('Authorization')).toBe('Bearer cloud-jwt')
    if (request.pathname === '/v1/sessions/thread/file/grant') {
      expect(request.searchParams.get('path')).toBe(name)
      return Response.json({ token: 'file-token' })
    }
    expect(request.pathname).toBe('/v1/runs/run/assets/grant')
    const body = JSON.parse(init.body)
    expect(body.path).toBe(name)
    return Response.json({ url: 'https://objects.example/' + (body.input_id ?? 'live') })
  })
  const open = async (runId, inputId) => {
    const player = new QueryObserver(client, api.sessionFileGrantQuery('thread', { path: name, inputId }, runId))
    const stop = player.subscribe(() => {})
    try {
      await player.getCurrentQuery().promise
      return player.getCurrentResult().data
    } finally {
      stop()
    }
  }
  api.setApiServerMode('local')
  const local = await open()
  expect(local).toBe('https://cloud.jaz.example/v1/sessions/thread/file?path=Track+%231.MP3&raw=1&grant=file-token')
  api.setApiServerMode('cloud')
  expect(await open('run', 'original')).toBe('https://objects.example/original')
  expect(await open('run', 'replacement')).toBe('https://objects.example/replacement')
  expect(await open('run')).toBe('https://objects.example/live')
  client.clear()
})

test('same-path Cloud attachments keep distinct bytes, grants, downloads and caches', async () => {
  const api = fixture()
  const client = new QueryClient()
  const path = 'reports/Q4 #1.csv'
  const inputId = 'original'
  const card = { uri: '/v1/runs/run/files/reports/Q4%20%231.csv', id: inputId }
  expect(api.cloudAttachmentReference('run', card)).toEqual({ path, inputId })
  expect(api.cloudAttachmentReference('other', card)).toBeUndefined()
  expect(api.cloudAttachmentReference('run', { uri: card.uri })).toBeUndefined()
  replace('fetch', async (url, init) => {
    const parsed = new URL(url)
    if (parsed.pathname.endsWith('/assets/grant')) {
      expect(JSON.parse(init.body)).toEqual({ path, input_id: inputId })
      return Response.json({ url: 'https://objects.example/original', size: 3, content_type: 'text/csv' })
    }
    expect(parsed.pathname).toBe('/v1/runs/run/files/reports/Q4%20%231.csv')
    return new Response(parsed.searchParams.get('input_id') === inputId ? '100' : '900')
  })
  const read = (id) => client.fetchQuery(api.sessionFileQuery('thread', { path, inputId: id }, 'run'))
  expect((await read()).content).toBe('900')
  expect((await read(inputId)).content).toBe('100')
  expect((await read('replacement')).content).toBe('900')
  expect(client.getQueryCache().getAll()).toHaveLength(3)
  const file = api.cloudAttachmentReference('run', card)
  const bytes = await api.sessionFileBytes('thread', file, undefined, 'run')
  expect(new TextDecoder().decode(bytes)).toBe('100')
  const update = await api.sessionFileUpdate('thread', file, { cloudRunId: 'run', maxBytes: 50 })
  expect(new TextDecoder().decode(update.bytes)).toBe('100')
  await api.grantSessionAsset('thread', file, undefined, 'run')
  const download = new URL(await api.sessionFileDownloadUrl('thread', file, 'run'))
  expect(download.searchParams.get('input_id')).toBe(inputId)
  expect(download.searchParams.get('download')).toBe('1')
  expect(download.searchParams.get('ticket')).toBe('rt_signed_abc')
})
