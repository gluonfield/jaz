import { historyPage } from '../historyPage'
import { app, BrowserWindow, session } from 'electron'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { installDroppedFileInspection } from '@main/fileActions'
import { configureLocalBackendTransport, registerLocalBackendTransport } from '@main/localBackendTransport'
import { configureAppPermissions, setTrustedRendererPath } from '@main/permissions'
import { LOCAL_BACKEND_TRANSPORT_URL, LOCAL_BACKEND_URL } from '@shared/localBackend'
import type { SessionMessages } from '@/lib/api/types'

const output = process.env.JAZ_LOCAL_BACKEND_TEST_DIR!
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.setPath('userData', join(output, 'profile'))
registerLocalBackendTransport()
let stage = 'startup'

async function run() {
  let healthy = true
  let cancelled = false
  let hanging = false
  let retryHTML = ''
  const widgetRequests: string[] = []
  let forbiddenHits = 0
  let ungrantedAssetHits = 0
  let redirectedAuthorization = ''
  let remoteMutations = 0
  const cloudWorkspace = { id: 'cloud', url: 'https://cloud.example', org_name: 'Cloud' }
  let activeWorkspace = 'local'
  const cloudStarted = new Set<string>()
  const closedStreams = new Set<string>()
  const stalledReads: ServerResponse[] = []
  const uploaded: string[] = []
  const projectFiles = new Map<string, string>()
  let initialPrompt = ''
  let openingRequestId = ''
  let submittedRequestId = ''
  let submittedFiles: string[] = []
  let visibleWindows = 0
  let focusedWindows = 0
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://fixture')
    const path = url.pathname
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Type', 'application/json')
    const origin = request.headers.origin
    const isAssetGrant = path === '/v1/sessions/stored-chat/assets/model.glb' && url.searchParams.get('grant') === 'ag_fixture'
    if (isAssetGrant) {
      response.setHeader('Access-Control-Allow-Origin', '*')
      response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
      response.setHeader('Access-Control-Allow-Headers', 'Range, If-Range')
      response.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag')
      response.setHeader('Access-Control-Allow-Private-Network', 'true')
      if (request.method === 'OPTIONS') {
        response.writeHead(204)
        response.end()
        return
      }
    } else {
      if (origin && origin !== 'null') {
        response.writeHead(403)
        response.end('origin is not allowed')
        return
      }
      if (origin) response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Jaz-Client-Platform')
      if (request.method === 'OPTIONS') {
        response.writeHead(204)
        response.end()
        return
      }
    }
    if (path.startsWith('/v1/mcp/apps/test/')) {
      widgetRequests.push(request.method + ' ' + path)
      response.end(JSON.stringify({ html: retryHTML }))
      return
    }
    if (path === '/health') {
      response.end(JSON.stringify({ ok: healthy, auth_required: true }))
      return
    }
    if (path === '/page') {
      response.setHeader('Content-Type', 'text/html')
      response.end('<!doctype html><title>Untrusted origin</title>')
      return
    }
    if (path === '/fixture/forbidden') forbiddenHits += 1
    if (path === '/v1/sessions/stored-chat/assets/model.glb') {
      if (url.searchParams.get('grant') !== 'ag_fixture' || request.headers.authorization) {
        ungrantedAssetHits += 1
        response.writeHead(401)
        response.end('{"code":"unauthorized"}')
        return
      }
      response.setHeader('Access-Control-Allow-Origin', '*')
      response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
      response.setHeader('Access-Control-Allow-Headers', 'Range, If-Range')
      response.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag')
      response.setHeader('Access-Control-Allow-Private-Network', 'true')
      if (request.method === 'OPTIONS') {
        response.writeHead(204)
        response.end()
        return
      }
      const asset = Buffer.from('GLTF01234567')
      response.setHeader('Content-Type', 'model/gltf-binary')
      response.setHeader('Accept-Ranges', 'bytes')
      response.setHeader('ETag', '"asset-1"')
      if (request.headers.range === 'bytes=0-3') {
        response.writeHead(206, { 'Content-Range': 'bytes 0-3/12', 'Content-Length': '4' })
        response.end(asset.subarray(0, 4))
        return
      }
      response.writeHead(200, { 'Content-Length': String(asset.length) })
      response.end(asset)
      return
    }
    if (path === '/fixture/remote-mutate') remoteMutations += 1
    if (path === '/fixture/redirected') {
      redirectedAuthorization = request.headers.authorization || ''
      response.end('{"redirected":true}')
      return
    }
    const resource = path === '/fixture/image' || path === '/fixture/events' || path === '/v1/bots/events'
    if (resource ? url.searchParams.get('ticket') !== 'fixture-ticket' : request.headers.authorization !== 'Bearer jaz_fixture') {
      response.writeHead(401)
      response.end('{"code":"unauthorized"}')
      return
    }
    if (path === '/fixture/redirect') {
      response.writeHead(302, { Location: backend.replace('127.0.0.1', 'localhost') + '/fixture/redirected' })
      response.end()
      return
    }
    if (path === '/fixture/local-redirect') {
      response.writeHead(302, { Location: '/v1/threads/stored-chat/messages' })
      response.end()
      return
    }
    if (path === '/fixture/redirect-method') {
      response.writeHead(Number(url.searchParams.get('status')), { Location: '/fixture/method' })
      response.end()
      return
    }
    if (path === '/fixture/image') {
      response.setHeader('Content-Type', 'image/svg+xml')
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>')
      return
    }
    if (path === '/fixture/events') {
      response.setHeader('Content-Type', 'text/event-stream')
      response.write('data: local-event\n\n')
      return
    }
    if (path === '/v1/auth/check') {
      response.end(JSON.stringify({ ok: true, auth_kind: 'bearer', resource_ticket: { token: 'fixture-ticket', expires_at: new Date(Date.now() + 60_000).toISOString() } }))
      return
    }
    if (path === '/v1/cloud/status' || path === '/v1/cloud/switch') {
      if (path.endsWith('/switch')) {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        activeWorkspace = JSON.parse(Buffer.concat(chunks).toString()).workspace_id
      }
      const connected = activeWorkspace === cloudWorkspace.id
      response.end(JSON.stringify({
        active_workspace_id: activeWorkspace,
        connected,
        status: connected ? 'connected' : 'disconnected',
        workspaces: [cloudWorkspace],
      }))
      return
    }
    if (activeWorkspace === 'cloud' && (path === '/v1/spaces' || path.endsWith('/events'))) {
      if (path !== '/v1/bots/events') {
        assert.equal(request.headers['x-jaz-cloud-workspace'], cloudWorkspace.id)
      }
      if (path.endsWith('/events')) {
        response.setHeader('Content-Type', 'text/event-stream')
        response.write(': open\n\n')
        response.on('close', () => { closedStreams.add(path) })
      } else {
        stalledReads.push(response)
      }
      cloudStarted.add(url.pathname + url.search)
      return
    }
    if (path === '/v1/spaces' && activeWorkspace === 'local') {
      assert.equal(request.headers['x-jaz-cloud-workspace'], undefined)
      response.end('{"spaces":[{"id":"local-project"}]}')
      return
    }
    if (path === '/v1/threads' && request.method === 'GET') {
      response.end('{"threads":[{"id":"local-thread","slug":"local-thread"}]}')
      return
    }
    if (path === '/v1/threads/stored-chat/messages') {
      const at = '2026-11-13T00:00:00Z'
      const transcript: SessionMessages = {
        session: { id: 'stored-chat', slug: 'stored-chat', runtime: 'acp', status: 'idle', created_at: at, updated_at: at, last_attention_at: at },
        messages: [{ seq: 1, role: 'user', content: 'Stored chat on disk', blocks: [], created_at: at }],
        events: [], ...historyPage(1),
      }
      response.setHeader('Content-Encoding', 'gzip')
      response.end(gzipSync(JSON.stringify(transcript)))
      return
    }
    if (path === '/fixture/mutate') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      response.end(Buffer.concat(chunks).toString())
      return
    }
    if (path === '/v1/spaces/fixture/files') {
      response.end('{"entries":[]}')
      return
    }
    if (path === '/v1/spaces/fixture/files/content' || path === '/v1/spaces/fixture/files/mkdir') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = Buffer.concat(chunks).toString()
      if (path.endsWith('/mkdir')) {
        const { path, parents } = JSON.parse(body)
        assert.equal(parents, true)
        projectFiles.set(path, 'directory')
      } else {
        assert.equal(request.method, 'PUT')
        projectFiles.set(url.searchParams.get('path')!, body)
      }
      response.end('{}')
      return
    }
    if (path === '/v1/threads' && request.method === 'POST') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      openingRequestId = JSON.parse(Buffer.concat(chunks).toString()).idempotency_key
      response.end(JSON.stringify({ id: 'folder-drop', slug: 'folder-drop' }))
      return
    }
    if (path === '/v1/sessions/folder-drop/attachments' || path === '/v1/threads/folder-drop/turns') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = Buffer.concat(chunks).toString()
      if (path.endsWith('/attachments')) {
        uploaded.push(body)
        response.end(JSON.stringify({ id: 'file', filename: 'sample.txt', content_type: 'text/plain' }))
      } else {
        const input = JSON.parse(body)
        initialPrompt = input.text
        submittedRequestId = input.client_request_id
        submittedFiles = input.attachment_ids
        response.end(JSON.stringify({
          turn: { id: 'opening', thread_id: 'folder-drop', client_request_id: submittedRequestId },
          replayed: false, queued: false,
        }))
      }
      return
    }
    if (path === '/fixture/method') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      response.end(JSON.stringify({ method: request.method, body: Buffer.concat(chunks).toString() }))
      return
    }
    if (path === '/fixture/hang') {
      hanging = true
      response.flushHeaders()
      response.on('close', () => { cancelled = true })
      return
    }
    response.writeHead(503)
    response.end('{"error":"Unavailable"}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const backend = `http://127.0.0.1:${address.port}`
  await app.whenReady()
  setTrustedRendererPath(join(output, 'renderer', 'index.html'))
  configureAppPermissions(session.defaultSession)
  configureLocalBackendTransport(session.defaultSession, backend)
  installDroppedFileInspection()
  const window = new BrowserWindow({ show: false, focusable: false, webPreferences: { preload: join(output, 'preload.cjs'), backgroundThrottling: false } })
  window.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error') console.error(message)
  })
  window.on('show', () => { visibleWindows += 1 })
  window.on('focus', () => { focusedWindows += 1 })
  const evaluate = (code: string) => window.webContents.executeJavaScript(code)
  const until = async (check: () => Promise<boolean> | boolean) => {
    const end = Date.now() + 18_000
    while (!await check()) {
      assert.ok(Date.now() < end, stage)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  stage = 'connect'
  await window.loadFile(join(output, 'renderer', 'index.html'))
  await until(() => evaluate('Boolean(window.fixture)'))
  await until(() => evaluate('document.documentElement.dataset.status === "disconnected"'))
  assert.equal(await evaluate('fixture.connect()'), null)
  await until(() => evaluate('document.documentElement.dataset.status === "connected"'))
  assert.equal(await evaluate('fixture.apiBaseUrl()'), LOCAL_BACKEND_URL)
  assert.equal(await evaluate(`fixture.apiUrl('/v1/hooks/shareable')`), LOCAL_BACKEND_URL + '/v1/hooks/shareable')
  stage = 'offline chat and mutation'
  window.webContents.debugger.attach()
  await window.webContents.debugger.sendCommand('Network.enable')
  await window.webContents.debugger.sendCommand('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  await until(() => evaluate('!navigator.onLine && fixture.offline()'))
  assert.equal((await evaluate('fixture.health()')).ok, true)
  assert.equal((await evaluate(`Promise.race([
    fixture.chat(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Local chat was paused offline')), 3000)),
  ])`)).messages[0].content, 'Stored chat on disk')
  assert.equal((await evaluate(`fixture.get('/fixture/local-redirect')`)).messages[0].content, 'Stored chat on disk')
  assert.deepEqual(await evaluate('fixture.mutate()'), { seen: true })
  for (const status of [301, 302, 303, 307, 308]) {
    assert.deepEqual(await evaluate(`fixture.post('/fixture/redirect-method?status=${status}', {seen:true})`), status < 307 ? { method: 'GET', body: '' } : { method: 'POST', body: '{"seen":true}' })
  }
  assert.equal(await evaluate(`fixture.get('/fixture/unavailable').then(() => 0, error => error.status)`), 503)
  stage = 'folder drop without a browser entry starts a thread'
  const directory = join(output, 'Folder fixture')
  const file = join(output, 'sample.txt')
  const unavailable = join(output, 'Missing folder link')
  await mkdir(directory)
  await writeFile(file, 'Sample attachment')
  await symlink(join(output, 'missing'), unavailable, 'dir')
  await evaluate(`fixture.showComposer()
    window.originalEntry = DataTransferItem.prototype.webkitGetAsEntry
    void (DataTransferItem.prototype.webkitGetAsEntry = () => null)`)
  await until(() => evaluate('Boolean(document.querySelector("textarea"))'))
  await evaluate(`(() => {
    const textarea = document.querySelector('textarea')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, 'Look at ')
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
  })()`)
  const sendButton = `document.querySelector('button[aria-label="Send message"]')`
  await until(() => evaluate(`${sendButton}?.disabled === false`))
  const drop = async (selector: string, files: string[]) => {
    const { x, y } = await evaluate(`(() => {
      const rect = document.querySelector('${selector}').getBoundingClientRect()
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
    })()`)
    const data = { items: [], files, dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await window.webContents.debugger.sendCommand('Input.dispatchDragEvent', { type, x, y, data })
    }
  }
  await drop('textarea', [directory, file, unavailable])
  await until(() => evaluate(`${sendButton}?.disabled === true`))
  await evaluate(`void document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
  assert.equal(await evaluate('fixture.submission'), undefined)
  await evaluate('resumeDroppedFileInspection()')
  await until(() => evaluate(`document.body.textContent.includes('Couldn’t access a dropped item') &&
    ${sendButton}?.disabled === false`))
  await evaluate(`${sendButton}.click()`)
  assert.equal(await evaluate('fixture.submission'), 'folder-drop')
  assert.equal(initialPrompt, `Look at [@Folder fixture](<${directory}>)`)
  assert.ok(openingRequestId)
  assert.equal(submittedRequestId, openingRequestId)
  assert.deepEqual(submittedFiles, ['file'])
  assert.equal(uploaded.length, 1)
  assert.match(uploaded[0], /filename="sample.txt"[\s\S]*Sample attachment/)
  stage = 'folder upload keeps nested project files and empty directories'
  await evaluate('void (DataTransferItem.prototype.webkitGetAsEntry = originalEntry)')
  await mkdir(join(directory, 'nested', 'empty'), { recursive: true })
  await mkdir(join(directory, '.git'))
  await writeFile(join(directory, '.git', 'HEAD'), 'private')
  await writeFile(join(directory, 'nested', '.env'), 'private')
  await writeFile(join(directory, 'nested', 'Thumbs.db'), 'private')
  await writeFile(join(directory, 'desktop.ini'), 'private')
  await writeFile(join(directory, 'nested', '0.txt'), 'inside')
  await Promise.all(Array.from({ length: 101 }, (_, i) => writeFile(join(directory, i + '.txt'), 'x')))
  const project = '[data-file-drop-scope] [data-file-drop-scope]'
  const preview = `document.querySelector('[role="dialog"]')`
  const confirmUpload = `[...${preview}.querySelectorAll('button')].find(button => button.textContent === 'Upload').click()`
  await drop(project, [directory])
  await until(() => evaluate(`${preview}?.textContent.includes('102 files · 107 B')`))
  assert.equal(projectFiles.size, 0)
  await evaluate(confirmUpload)
  await until(() => projectFiles.size >= 103)
  await until(() => evaluate(`!document.querySelector('[aria-label="Uploading"]')`))
  assert.equal(projectFiles.size, 103)
  assert.equal(projectFiles.get('Folder fixture/nested/empty'), 'directory')
  assert.equal(projectFiles.get('Folder fixture/nested/0.txt'), 'inside')
  for (const i of Array.from({ length: 101 }).keys()) assert.equal(projectFiles.get('Folder fixture/' + i + '.txt'), 'x')
  stage = 'a hidden folder does not discard a visible file in the same drop'
  await drop(project, [join(directory, '.git'), file])
  await until(() => evaluate(`${preview}?.textContent.includes('1 file · 17 B')`))
  assert.equal(projectFiles.size, 103)
  await evaluate(confirmUpload)
  await until(() => projectFiles.has('sample.txt'))
  await until(() => evaluate(`!document.querySelector('[aria-label="Uploading"]')`))
  assert.equal(projectFiles.size, 104)
  assert.equal(projectFiles.get('sample.txt'), 'Sample attachment')
  stage = 'attached Cloud rejects a loose file colliding with a snapshot'
  assert.equal(await evaluate('fixture.switchWorkspace("cloud")'), null)
  const conflict = directory + '.zip'
  await writeFile(conflict, 'existing archive')
  await drop('textarea', [directory, conflict])
  await until(() => evaluate(`document.body.textContent.includes('Rename duplicate items')`))
  assert.equal(await evaluate(`Boolean(document.querySelector('button[aria-label^="Remove "]'))`), false)
  stage = 'attached Cloud offers a snapshot and cancels it on workspace change'
  await drop('textarea', [directory])
  await until(() => evaluate(`${preview}?.textContent.includes('ZIP snapshot')`))
  assert.equal(await evaluate('document.querySelector("textarea").value'), '')
  assert.equal(await evaluate('fixture.switchWorkspace("local")'), null)
  await until(() => evaluate(`!${preview}`))
  stage = 'isolated offline MCP widgets'
  const html = `<script>
    const send = (method, params, id) => parent.postMessage({ jsonrpc: '2.0', method, params, ...(id !== undefined && { id }) }, '*')
    addEventListener('message', ({ data }) => {
      if (data.id === 1) {
        send('ui/notifications/initialized', {})
        send('ui/notifications/initialized', {})
      }
      if (data.method === 'ui/notifications/tool-input') window.input = data.params.arguments
      if (data.method !== 'ui/notifications/tool-result') return
      const { structuredContent, _meta } = data.params
      document.body.textContent += [window.input.n, structuredContent.n, _meta.n, document.cookie, new Function('return 42')()].join('/')
      send('jaz/intrinsic-height', { height: 75 })
      send('ui/notifications/size-changed', { height: 214 })
      send('jaz/intrinsic-height', { height: 10 })
    })
    send('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'Offline', version: '1' }, appCapabilities: {} }, 1)
  </script><body></body>`
  const apps = [1, 2].map((n) => ({
    server_id: 'test', tool: 'test', arguments: { n },
    mcp: { server_id: 'test', tool: 'test', plugin_name: 'Calculator', title: 'Compute', invocation_id: String(n) },
    result: { content: [], structuredContent: { n }, _meta: { n } },
  }))
  await evaluate(`void (window.removeWidgets = fixture.showWidgets(${JSON.stringify(html)}, ${JSON.stringify(apps)}))`)
  await until(() => evaluate('document.querySelectorAll("iframe[style*=\\"214px\\"]").length === 2'))
  const widgets = window.webContents.mainFrame.frames.filter((frame) => frame.url.startsWith('jaz-widget:'))
  assert.equal(widgets.length, 2)
  assert.notEqual(widgets[0].origin, widgets[1].origin)
  for (const [index, widget] of widgets.entries()) {
    const n = index + 1
    assert.equal(await widget.executeJavaScript('document.body.textContent'), `${n}/${n}/${n}//42`)
    assert.equal(await widget.executeJavaScript('typeof window.jaz'), 'undefined')
    await assert.rejects(widget.executeJavaScript('parent.document.title'))
  }
  const toggle = 'document.querySelector("iframe[title=\\"Calculator Compute\\"]").parentElement.previousElementSibling'
  assert.equal(await evaluate(`${toggle}.innerText`), 'Calculator Compute')
  await evaluate(`${toggle}.click()`)
  await until(() => evaluate(`${toggle}.getAttribute('aria-expanded') === 'false'`))
  await evaluate(`${toggle}.click()`)
  await until(() => evaluate(`${toggle}.getAttribute('aria-expanded') === 'true'`))
  assert.equal(await widgets[0].executeJavaScript('document.body.textContent'), '1/1/1//42')
  await evaluate('removeWidgets()')

  stage = 'widget fallback and Skybridge retry'
  const bridge = await readFile(join(output, '../../../protocol/mcpapp/bridge.js'), 'utf8')
  retryHTML = `<script data-skybridge>${bridge}</script>
    <body style="margin:0"><script>
      addEventListener('openai:set_globals', () => {
        if (!openai.toolOutput) return
        document.body.textContent = [openai.toolInput.n, openai.toolOutput.n, openai.toolResponseMetadata.n].join('/')
        document.body.style.height = '181px'
      })
    </script></body>`
  const broken = '<script>throw new Error("App failed")</script>'
  const payload = { ...apps[0], result: { content: [{ type: 'text', text: '![Saved answer](expression://a)' }], structuredContent: { n: 2 }, _meta: { n: 3 } } }
  const failedApp = `<script>${bridge}</script>${broken}`
  await evaluate(`void (window.removeWidgets = fixture.showWidgets(${JSON.stringify(failedApp)}, [${JSON.stringify(payload)}]))`)
  await until(() => evaluate('document.body.innerText.includes("Saved answer")'))
  assert.equal(await evaluate('document.body.innerText.includes("expression://")'), false)
  await evaluate('Array.from(document.querySelectorAll("button")).find(button => button.innerText === "Retry").click()')
  await until(() => evaluate('document.querySelector("iframe")?.clientHeight === 181'))
  const retried = window.webContents.mainFrame.frames.find((frame) => frame.url.startsWith('jaz-widget:'))!
  assert.equal(await retried.executeJavaScript('document.body.textContent'), '1/2/3')
  assert.deepEqual(widgetRequests, ['GET /v1/mcp/apps/test/resource'])
  await evaluate('removeWidgets()')

  stage = 'offline streaming and embedded resources'
  assert.equal(await evaluate('fixture.stream()'), 'local-event')
  assert.equal(await evaluate(`new Promise(resolve => {
    const image = new Image()
    image.onload = () => resolve(image.naturalWidth)
    image.onerror = () => resolve(0)
    image.src = fixture.embedded()
  })`), 4)
  stage = 'cancellation'
  await evaluate(`void (window.hanging = fetch(fixture.backendTransportUrl(${JSON.stringify(LOCAL_BACKEND_URL + '/fixture/hang')}), {headers:{Authorization:'Bearer jaz_fixture'}, signal:(window.abort = new AbortController()).signal}).then(response => response.text()).catch(error => error.name))`)
  await until(() => hanging)
  await evaluate('abort.abort()')
  assert.equal(await evaluate('hanging'), 'AbortError')
  await until(() => cancelled)
  stage = 'return to Local with Cloud fetches and streams stalled'
  await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  })
  assert.equal(await evaluate('fixture.switchWorkspace("cloud")'), null)
  await evaluate('fixture.showWorkspaceSwitcher()')
  const cloudButton = `document.querySelector('button[aria-label="Workspace: Cloud"]')`
  await until(() => evaluate(`Boolean(${cloudButton})`))
  await evaluate('fixture.startCloudReads()')
  await until(() => cloudStarted.size === 8)
  await evaluate(`${cloudButton}.click()`)
  const localRow = `[...document.querySelectorAll('[role="menuitemradio"]')].find(row => row.textContent.trim() === 'Local')`
  await until(() => evaluate(`Boolean(${localRow})`))
  const passage = `document.querySelector('[role="status"][aria-label="Switching to Local"]')`
  const webgl = await evaluate(`Boolean(document.createElement('canvas').getContext('webgl'))`)
  assert.deepEqual(await evaluate(`
    (${localRow}).click();
    ({ switching: Boolean(${passage}), workspace: fixture.currentWorkspace() })
  `), { switching: webgl, workspace: 'cloud' })
  await until(() => evaluate(`fixture.currentWorkspace() === 'local' && !${passage}`))
  const switched = await evaluate(`Promise.race([
    (async () => ({
      workspace: fixture.currentWorkspace(),
      projects: await fixture.projects(),
      threads: await fixture.sidebar(),
      discarded: await fixture.cloudReads(),
    }))(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Local switch waited for Cloud')), 3000)),
  ])`)
  assert.deepEqual(switched, {
    workspace: 'local',
    projects: [{ id: 'local-project' }],
    threads: [{ id: 'local-thread', slug: 'local-thread' }],
    discarded: Array(6).fill('AbortError'),
  })
  await until(() => closedStreams.size === 2)
  for (const response of stalledReads) response.end('{}')
  stage = 'remote transport and redirects remain offline'
  assert.equal(await evaluate(`fetch(${JSON.stringify(backend + '/health')}).then(() => true, () => false)`), false)
  assert.equal(await evaluate(`fixture.remoteMutation(${JSON.stringify(backend)})`), false)
  assert.equal(await evaluate(`fixture.get('/fixture/redirect').then(() => true, () => false)`), false)
  assert.equal(redirectedAuthorization, '')
  assert.equal(remoteMutations, 0)
  stage = 'real outage and recovery'
  healthy = false
  await until(() => evaluate('document.documentElement.dataset.status === "reconnecting" && document.body.textContent.includes("Reconnecting to backend")'))
  healthy = true
  await until(() => evaluate('document.documentElement.dataset.status === "connected"'))
  stage = 'reject other origins, opaque frames and other targets'
  const untrusted = new BrowserWindow({ show: false, focusable: false, webPreferences: { offscreen: true } })
  await untrusted.loadURL(backend + '/page')
  assert.notEqual(await untrusted.webContents.executeJavaScript(`fetch(${JSON.stringify(LOCAL_BACKEND_TRANSPORT_URL + '/fixture/forbidden')}).then(response => response.status, () => 0)`), 200)
  assert.equal(await evaluate(`fetch('jaz-local://other/fixture/forbidden').then(response => response.status)`), 403)
  await evaluate(`new Promise(resolve => {
    addEventListener('message', event => { if (event.data === 'opaque-done') resolve() }, {once:true})
    const frame = document.createElement('iframe')
    frame.sandbox = 'allow-scripts'
    frame.srcdoc = ${JSON.stringify(`<script>fetch('${LOCAL_BACKEND_TRANSPORT_URL}/fixture/forbidden').finally(() => parent.postMessage('opaque-done', '*'))</script>`)}
    document.body.append(frame)
  })`)
  assert.equal(forbiddenHits, 0)
  stage = 'sandboxed srcDoc iframe streams single-file asset grant with Range'
  const assetResult = await evaluate(`new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sandboxed asset fetch timed out')), 5000)
    addEventListener('message', event => {
      if (event.data?.type === 'asset-grant-result') {
        clearTimeout(timer)
        resolve(event.data)
      }
    }, {once:true})
    const frame = document.createElement('iframe')
    frame.sandbox = 'allow-scripts allow-forms'
    frame.srcdoc = ${JSON.stringify(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src ${LOCAL_BACKEND_TRANSPORT_URL}"></head><body><script>
      (async () => {
        const res = await fetch('${LOCAL_BACKEND_TRANSPORT_URL}/v1/sessions/stored-chat/assets/model.glb?grant=ag_fixture', {
          headers: { Range: 'bytes=0-3' },
          credentials: 'omit',
        });
        const text = await res.text();
        let ungranted = 0;
        try {
          const bad = await fetch('${LOCAL_BACKEND_TRANSPORT_URL}/v1/sessions/stored-chat/assets/model.glb', { credentials: 'omit' });
          ungranted = bad.status;
        } catch {
          ungranted = -1;
        }
        parent.postMessage({
          type: 'asset-grant-result',
          status: res.status,
          range: res.headers.get('Content-Range'),
          text,
          ungranted,
        }, '*');
      })().catch((err) => parent.postMessage({ type: 'asset-grant-result', error: String(err) }, '*'));
    </script></body></html>`)}
    document.body.append(frame)
  })`)
  assert.deepEqual(assetResult, { type: 'asset-grant-result', status: 206, range: 'bytes 0-3/12', text: 'GLTF', ungranted: 403 })
  assert.equal(ungrantedAssetHits, 0)
  stage = 'ordinary HTTP CORS and redirect credentials'
  await window.webContents.debugger.sendCommand('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  assert.equal(await evaluate(`fixture.get('/fixture/redirect').then(() => true, () => false)`), false)
  assert.equal(redirectedAuthorization, '')
  assert.equal(remoteMutations, 0)
  await untrusted.loadURL(backend.replace('127.0.0.1', 'localhost') + '/page')
  assert.equal(await untrusted.webContents.executeJavaScript(`fetch(${JSON.stringify(backend + '/health')}).then(() => true, () => false)`), false)
  assert.equal(window.isVisible(), false)
  assert.equal(window.isFocused(), false)
  await writeFile(join(output, 'report.json'), JSON.stringify({ offlineChat: true, recovery: true, isolated: true, visibleWindows, focusedWindows }))
  untrusted.destroy()
  window.destroy()
  server.closeAllConnections()
  server.close()
  app.quit()
}

void run().catch((error) => {
  console.error(stage, error)
  app.exit(1)
})
