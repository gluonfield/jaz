import { app, BrowserWindow, WebContentsView, ipcMain, session, shell, webContents, type NativeImage } from 'electron'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { X509Certificate } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ClaudeVoiceBridge, installClaudeVoice } from '@main/claudeVoice'
import { installBrowserControl } from '@main/browserControl'
import { attachWindowOpenHandler } from '@main/browserPopups'
import { attachPreviewWebviews, configureBrowserSessions, openPreviewURL, previewHostPreferences, setPreviewURLTarget } from '@main/previewSession'
import { createConnectionSession } from '@main/connectionSession'
import { installDroppedFileInspection } from '@main/fileActions'
import { attachCloseShortcut } from '@main/closeShortcut'
import { installBrowserPasswords } from '@main/browserPasswords'
import { installBrowserDownloads } from '@main/browserDownloads'
import { BrowserPasswordStore } from '@main/browserPasswordStore'
import { PREVIEW_PARTITION } from '@shared/preview'
import { assertUntrustedProfileCaller, prepareProfileFixture } from './profiles'
import { accessibilityFixture, accessibilityFrame } from './accessibility'
import { configureHybridFixture } from './hybrid-fixture'
import { installPasskeyFixtures } from './passkey-fixtures'
import { exerciseBrowserPopups } from './popups'
import { configureAppPermissions, setTrustedRendererPath } from '@main/permissions'
import { clipboardFixture, exerciseClipboard } from './clipboard'
import { configureLocalBackendTransport, registerLocalBackendTransport } from '@main/localBackendTransport'

process.on('uncaughtException', (error) => {
  console.error(error)
  process.exit(1)
})

const packagedRendererPath = join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'renderer', 'index.html')
app.setName('Jaz')
setTrustedRendererPath(packagedRendererPath)
registerLocalBackendTransport()
let probingNavigation = false
let navigationRequests: { url: string; webContentsId: number }[] = []
// The suite runs on the developer's own desktop: no Dock icon, no focus and no
// visible windows (popups included). Input is injected; focus is emulated over CDP.
if (process.platform === 'darwin') {
  app.setActivationPolicy('prohibited')
  app.commandLine.appendSwitch('use-mock-keychain')
}
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-start-navigation', ({ url, isMainFrame }) => {
    if (probingNavigation && isMainFrame && contents.getType() === 'webview') {
      navigationRequests.push({ url, webContentsId: contents.id })
    }
  })
  const setWindowOpenHandler = contents.setWindowOpenHandler.bind(contents)
  contents.setWindowOpenHandler = (handler) => setWindowOpenHandler((details) => {
    const response = handler(details)
    return response.action === 'allow'
      ? { ...response, overrideBrowserWindowOptions: { ...response.overrideBrowserWindowOptions, show: false, focusable: false } }
      : response
  })
})
app.setPath('userData', join(process.env.JAZ_BROWSER_SMOKE_DIR!, `profile-${process.pid}`))
app.commandLine.appendSwitch('host-resolver-rules', 'MAP linkedin.com 127.0.0.1, MAP www.linkedin.com 127.0.0.1')
const timeout = Number(process.env.JAZ_BROWSER_SMOKE_TIMEOUT_MS || 30000)
const googlePasskeys = process.env.JAZ_BROWSER_SMOKE_SUITE === 'google-passkeys'
const openedURLs: string[] = []
const marketplace = process.env.JAZ_BROWSER_SMOKE_SUITE === 'marketplace'
const botChat = process.env.JAZ_BROWSER_SMOKE_SUITE === 'bot-chat'
const inlineWidget = ['inline-widget', 'inline-widget-web'].includes(process.env.JAZ_BROWSER_SMOKE_SUITE ?? '')
const environmentPublish = process.env.JAZ_BROWSER_SMOKE_SUITE === 'environment-publish'
const wordDocuments = process.env.JAZ_BROWSER_SMOKE_SUITE === 'word-documents'
const enforceHidden = inlineWidget || marketplace || wordDocuments || environmentPublish || googlePasskeys ||
  ['bot-panel', 'bot-chat', 'markdown-documents', 'browser-visibility', 'browser-close', 'side-panel', 'address-bar', 'canvas', 'app-navigation', 'layout', 'session-config', 'model-picker'].includes(process.env.JAZ_BROWSER_SMOKE_SUITE ?? '')
if (enforceHidden) {
  app.on('browser-window-created', (_, window) => {
    window.on('show', () => {
      throw new Error('Offscreen smoke test displayed a window')
    })
  })
  app.on('browser-window-focus', () => {
    throw new Error('Offscreen smoke test took window focus')
  })
}
shell.openExternal = async (url) => { openedURLs.push(url) }
if (googlePasskeys) installPasskeyFixtures()
const popupURLs: string[] = []
const tabURLs: string[] = []
app.on('web-contents-created', (_event, contents) => attachWindowOpenHandler(contents, shell.openExternal, (url) => {
  const opened = openPreviewURL(url, contents)
  if (opened) tabURLs.push(url)
  return opened
}))
ipcMain.on('jaz:set-preview-url-target-active', (event, active) => setPreviewURLTarget(event.sender, active === true))
ipcMain.on('jaz:open-external-url', (_event, url: string) => openedURLs.push(url))
installBrowserControl()
installBrowserPasswords()
process.on('unhandledRejection', (error) => {
  console.error(error)
  process.exit(1)
})
ipcMain.handle('smoke:backend', () => process.env.JAZ_BROWSER_SMOKE_BACKEND)
ipcMain.handle('smoke:browser-exists', (_event, id: number) => Boolean(webContents.fromId(id)))
ipcMain.handle('smoke:opened-urls', () => openedURLs)
ipcMain.handle('smoke:popup-urls', () => popupURLs)
ipcMain.handle('smoke:tab-urls', () => tabURLs)

let pendingProxy: { response: ServerResponse; url: string } | undefined
let proxyWaiter: ServerResponse | undefined
let firstNavigation: IncomingHttpHeaders | undefined
const resourceRequests: Record<string, IncomingHttpHeaders> = {}
let passwordOrigin = ''
const server = createServer(async (request, response) => {
  if (request.url?.startsWith('/clipboard')) {
    response.setHeader('Content-Type', 'text/html')
    response.end(clipboardFixture(new URL(request.url, `http://${request.headers.host}`)))
    return
  }
  if (request.url === '/claude-owner') {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>Trusted voice owner</title>')
    return
  }
  if (request.url === '/health') {
    response.setHeader('Content-Type', 'application/json')
    response.end('{"ok":true,"auth_required":false}')
    return
  }
  if (request.url === '/appearance') {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><style>body{color:#1d1d1f;font:24px system-ui}html.dark{background:#121212}html.dark,html.scheme{color-scheme:dark}html.dark body,html.scheme body{color:#eee}</style><h1>Readable page</h1>')
    return
  }
  if (request.url === '/early-signin') {
    response.setHeader('Content-Type', 'text/html')
    response.end(`<script>window.auth = window.open('/target?early', '_blank')</script>`)
    return
  }
  if (request.url === '/navigation-frame') {
    response.setHeader('Content-Type', 'text/html')
    response.end('<script>addEventListener("message", () => { location.hash = "check" })</script>')
    return
  }
  if (request.url === '/file-fixture') {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ path: join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'report.html') }))
    return
  }
  if (request.method === 'POST' && request.url === '/image-fixture') {
    await writeFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'cache-chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"><rect width="24" height="12" fill="blue"/></svg>')
    response.writeHead(204)
    response.end()
    return
  }
  if (request.method === 'POST' && (request.url === '/workbook-fixture' || request.url === '/slides-fixture')) {
    const [dest, source] = request.url === '/slides-fixture' ? ['yield.pptx', 'yield-revised.pptx'] : ['workbook.xlsx', 'workbook-rewritten.xlsx']
    const dir = process.env.JAZ_BROWSER_SMOKE_DIR!
    await writeFile(join(dir, dest), await readFile(join(dir, source)))
    response.writeHead(204)
    response.end()
    return
  }
  if (request.method === 'POST' && request.url === '/generated-image-fixture') {
    await writeFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'generated.png'), await readFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'icon-1024.png')))
    response.writeHead(204)
    response.end()
    return
  }
  if (request.url === '/v1/preview/files' || request.url?.startsWith('/v1/sessions/tabs/file?')) {
    const body: Buffer[] = []
    for await (const chunk of request) {
      body.push(chunk)
    }
    const upstream = await fetch(process.env.JAZ_BROWSER_SMOKE_BACKEND + request.url, {
      method: request.method,
      body: request.method === 'POST' ? Buffer.concat(body) : undefined,
    })
    response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('Content-Type') || 'application/octet-stream' })
    response.end(Buffer.from(await upstream.arrayBuffer()))
    return
  }
  if (request.url === '/password-origin') {
    response.end(passwordOrigin)
    return
  }
  if (request.url?.startsWith('/accessibility')) {
    response.setHeader('Content-Type', 'text/html')
    response.end(request.url.startsWith('/accessibility-frame')
      ? accessibilityFrame(new URL(request.url, `http://${request.headers.host}`))
      : accessibilityFixture(`http://${request.headers.host}`))
    return
  }
  if (request.url === '/target' && !firstNavigation) {
    firstNavigation = request.headers
  }
  if (request.url === '/browser-identity') {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ firstNavigation, request: request.headers, chromeVersion: process.versions.chrome, appUserAgent: session.defaultSession.getUserAgent() }))
    return
  }
  if (request.url === '/resource-identities') {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify(resourceRequests))
    return
  }
  if (request.url === '/remote-chart.svg' || request.url === '/word-remote-probe.svg' || request.url === '/favicon.ico') {
    resourceRequests[request.url] = request.headers
    response.setHeader('Content-Type', 'image/svg+xml')
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="blue"/></svg>')
    return
  }
  if (request.url === '/canvas-link') {
    response.setHeader('Content-Type', 'text/html')
    response.end(`<script>parent.postMessage({ type: 'fixture:canvas-link', request: ${JSON.stringify(request.headers)}, referrer: document.referrer, userAgent: navigator.userAgent }, '*')</script>`)
    return
  }
  if (request.url === '/profile-session') {
    response.end(request.headers.cookie?.includes('jaz_import_fixture=signed-in-fixture') ? 'Imported session is active' : 'Not signed in')
    return
  }
  if (request.url === '/wait-for-proxy') {
    if (pendingProxy) {
      response.end()
    } else {
      proxyWaiter = response
    }
    return
  }
  if (request.url === '/release-proxy') {
    pendingProxy!.response.end(JSON.stringify({ url: pendingProxy!.url, base_url: new URL('/', pendingProxy!.url).href }))
    pendingProxy = undefined
    response.end()
    return
  }
  if (request.url === '/v1/preview/proxies') {
    let body = ''
    for await (const chunk of request) {
      body += chunk
    }
    response.setHeader('Content-Type', 'application/json')
    const url = JSON.parse(body).url as string
    if (new URL(url).pathname === '/cancelled-navigation') {
      pendingProxy = { response, url }
      proxyWaiter?.end()
      proxyWaiter = undefined
      return
    }
    const source = new URL(url)
    if (source.searchParams.get('preview') === 'direct') {
      source.hostname = 'jaz-preview-fixture.localhost'
    }
    response.end(JSON.stringify({ url: source.href, base_url: new URL('/', url).href }))
    return
  }
  const pathname = new URL(request.url!, 'http://localhost').pathname
  const name = pathname === '/target' ? 'target.html' : pathname === '/navigation-app.html' ? 'navigation-app.html' : /\.(m?js|wasm|css|woff2?|png|webmanifest)$/.test(pathname) ? pathname.slice(1) : 'index.html'
  response.setHeader('Content-Type', /\.m?js$/.test(name) ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm' : name.endsWith('.css') ? 'text/css' : name.endsWith('.woff2') ? 'font/woff2' : name.endsWith('.png') ? 'image/png' : name.endsWith('.webmanifest') ? 'application/manifest+json' : 'text/html')
  response.end(await readFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, name)))
})
server.listen(0, '127.0.0.1', async () => {
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing test server address')
  }
  await app.whenReady()
  if (googlePasskeys) configureHybridFixture(session.fromPartition(PREVIEW_PARTITION))
  configureBrowserSessions(
    join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'chrome.js'),
    join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'passkeyFallback.js'),
    join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'browserPasswordsFrame.js'),
  )
  ipcMain.handle('smoke:navigation-probe', (_event, enabled?: boolean) => {
    if (enabled !== undefined) {
      probingNavigation = enabled
      navigationRequests = []
      const protocol = session.fromPartition(PREVIEW_PARTITION).protocol
      for (const scheme of ['http', 'https']) {
        if (enabled) {
          protocol.handle(scheme, (request) => {
            const query = new URL(request.url).searchParams
            const title = googlePasskeys && query.has('cloud-fixture') ? 'Google Cloud Platform' : 'Address probe'
            const hop = query.has('post')
              ? `<form method="post" action="${query.get('post')}"></form><script>document.forms[0].submit()</script>`
              : query.has('replace') ? `<script>history.replaceState(null, '', ${JSON.stringify(query.get('replace'))})</script>` : ''
            return new Response(`<!doctype html><title>${title}</title>${hop}`, { headers: { 'Content-Type': 'text/html' } })
          })
        } else {
          protocol.unhandle(scheme)
        }
      }
    }
    return navigationRequests
  })
  installBrowserDownloads()
  process.env.ELECTRON_RENDERER_URL = `http://127.0.0.1:${address.port}`
  configureLocalBackendTransport(session.defaultSession, process.env.JAZ_BROWSER_SMOKE_BACKEND!)
  installDroppedFileInspection()
  configureAppPermissions(session.defaultSession)
  const cert = await readFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'cert.pem'))
  const fingerprint = new X509Certificate(cert).fingerprint256
  session.fromPartition(PREVIEW_PARTITION).setCertificateVerifyProc(({ hostname, certificate }, callback) => {
    callback(['localhost', 'linkedin.com', 'www.linkedin.com'].includes(hostname) && new X509Certificate(certificate.data).fingerprint256 === fingerprint ? 0 : -3)
  })
  const secureServer = createSecureServer({ cert, key: await readFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'key.pem')) }, async (request, response) => {
    response.setHeader('Content-Type', 'text/html')
    const url = new URL(request.url!, `https://${request.headers.host}`)
    if (['linkedin.com', 'www.linkedin.com'].includes(url.hostname) || request.url === '/?blocked') {
      const signIn = request.url === '/login'
      const allowed = request.url === '/?allowed'
      response.writeHead(signIn || allowed ? 200 : 403)
      response.end(`<h1>${signIn ? 'LinkedIn sign in' : allowed ? 'LinkedIn feed' : 'Blocked'}</h1>`)
      return
    }
    if (request.method === 'POST') {
      request.resume()
      response.writeHead(303, { Location: '/welcome' })
      response.end()
      return
    }
    response.end(request.url === '/welcome' ? '<h1>Signed in</h1>' : `<!doctype html><html><head><style>
body{font:16px system-ui;padding:60px;background:#faf9f6;color:#242424}form{display:grid;gap:16px;max-width:340px}input,button{font:inherit;padding:12px;border:1px solid #ccc;border-radius:8px}h1{font-weight:550}
</style></head><body><h1>Account sign in</h1><form method="post"><label>Email<input name="username" autocomplete="username" type="email"></label><label>Password<input name="password" autocomplete="current-password" type="password"></label><button>Sign in</button></form></body></html>`)
  })
  await new Promise<void>((resolve) => secureServer.listen(0, '127.0.0.1', resolve))
  const secureAddress = secureServer.address()
  if (!secureAddress || typeof secureAddress === 'string') {
    throw new Error('Missing HTTPS fixture address')
  }
  passwordOrigin = `https://localhost:${secureAddress.port}`
  await prepareProfileFixture(app.getPath('userData'), passwordOrigin)
  const claudeOrigin = process.env.JAZ_BROWSER_SMOKE_BACKEND!
  installClaudeVoice({ origin: claudeOrigin, preload: join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'index.js') })
  await session.fromPartition(PREVIEW_PARTITION).cookies.set({ url: claudeOrigin, name: 'voice-fixture-session', value: 'signed-in', httpOnly: true })
  ipcMain.handle('smoke:claude-fixture', async (_event, delay?: boolean) => {
    const response = await fetch(claudeOrigin + '/fixture/claude', delay ? { method: 'POST' } : {})
    return response.json()
  })
  ipcMain.handle('smoke:claude-owner', async () => {
    const owner = new BrowserWindow({ show: false, focusable: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'index.js') } })
    try {
      await owner.loadURL(process.env.ELECTRON_RENDERER_URL + '/claude-owner')
      return await owner.webContents.executeJavaScript('window.jaz.claudeVoice.send("voice-fixture", JSON.stringify({type:"interrupt"})).then(() => false, () => true)')
    } finally {
      owner.destroy()
    }
  })
  ipcMain.handle('smoke:claude-navigation', async () => {
    const owner = new BrowserWindow({ show: false, focusable: false })
    const bridge = new ClaudeVoiceBridge(owner, () => {}, { origin: claudeOrigin, preload: join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'index.js') })
    try {
      await bridge.request({ type: 'start', id: 'reload-fixture', options: { sdp: 'v=0\r\nfixture-offer', context: 'Thread context', voice: 'buttery' } })
      await owner.loadURL('about:blank')
      return bridge.window.isDestroyed()
    } finally {
      bridge.dispose()
      owner.destroy()
    }
  })
  ipcMain.handle('smoke:claude-windows', () => Promise.all(BrowserWindow.getAllWindows().filter((window) => window.webContents.getURL().startsWith(claudeOrigin)).map(async (window) => ({
    visible: window.isVisible(),
    focused: window.isFocused(),
    privilegedPage: await window.webContents.executeJavaScript('Boolean(window.jaz) || typeof require !== "undefined"'),
  }))))
  const window = new BrowserWindow({
    width: 1050,
    height: 850,
    show: false,
    focusable: !enforceHidden && !botChat && process.env.JAZ_BROWSER_SMOKE_SUITE !== 'cloud-thread-history',
    webPreferences: {
      ...previewHostPreferences(join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'preload.js')),
      offscreen: inlineWidget || marketplace || environmentPublish || botChat,
      backgroundThrottling: false,
      sandbox: !googlePasskeys,
    },
  })
  attachCloseShortcut(window)
  ipcMain.handle('smoke:popup-bounds', (_event, id: number) => {
    const view = window.contentView.children.find(child => child instanceof WebContentsView && child.webContents.id === id)
    return view?.getVisible() ? view.getBounds() : null
  })
  if (googlePasskeys) {
    ipcMain.handle('jaz:configure-notifications', () => true)
    createConnectionSession({
      rendererPath: '',
      startLocal: async () => { throw new Error('Unexpected local startup') },
      stopConsumers: () => {},
    }).attach(window)
  }
  let painted: NativeImage | undefined
  let paintFrames = 0
  let paintedAt = 0
  window.webContents.on('paint', (_event, _dirty, image) => {
    painted = image
    paintFrames++
    paintedAt = Date.now()
  })
  if (process.env.JAZ_BROWSER_SMOKE_PID_FILE) await writeFile(process.env.JAZ_BROWSER_SMOKE_PID_FILE, String(process.pid))
  ipcMain.handle('smoke:paint', async (_event, name: string, rect?: { x: number; y: number; width: number; height: number }) => {
    if (!painted || !/^[a-z-]+$/.test(name)) throw new Error('Missing passive paint frame or invalid name')
    const frame = painted
    const frames = paintFrames
    const at = paintedAt
    await writeFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, name + '.png'), frame.toPNG())
    const image = rect ? frame.crop({ x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height) }) : frame
    const pixels = image.toBitmap()
    let min = 255
    let max = 0
    for (let index = 0; index < pixels.length; index += 4) {
      const value = (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
    let high = 0
    for (let index = 0; index < pixels.length; index += 4) {
      if ((pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3 > (min + max) / 2) high++
    }
    return { contrast: max - min, inkPixels: Math.min(high, pixels.length / 4 - high), frames, paintedAt: at }
  })
  if (!inlineWidget && !botChat && !googlePasskeys && !wordDocuments && !marketplace) await exerciseClipboard(process.env.ELECTRON_RENDERER_URL, packagedRendererPath)
  attachPreviewWebviews(window.webContents)
  ipcMain.handle('smoke:password-store', async () => {
    const file = join(app.getPath('userData'), 'browser-passwords.enc')
    const encrypted = await readFile(file)
    const records = new BrowserPasswordStore(file).read()
    return { count: records.length, plaintext: records.some((record) => encrypted.includes(Buffer.from(record.password)) || encrypted.includes(Buffer.from(record.username))) }
  })
  let pointerPressed = false
  ipcMain.handle('smoke:pointer', async (_event, type: 'mouseDown' | 'mouseMove' | 'mouseUp', x: number, y: number, button: 'left' | 'right' = 'left') => {
    if (type === 'mouseDown') {
      pointerPressed = true
    }
    if (type === 'mouseUp') {
      pointerPressed = false
    }
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: { mouseDown: 'mousePressed', mouseMove: 'mouseMoved', mouseUp: 'mouseReleased' }[type],
      x, y,
      button: type === 'mouseMove' && !pointerPressed ? 'none' : button,
      buttons: pointerPressed ? button === 'left' ? 1 : 2 : 0,
      clickCount: type === 'mouseMove' ? 0 : 1,
    })
    await window.webContents.executeJavaScript('new Promise(requestAnimationFrame)')
  })
  window.webContents.on('console-message', ({ level, message }) => {
    if (level === 'warning' || level === 'error') {
      console.error(message)
    }
  })
  ipcMain.handle('smoke:key', async (_event, keyCode: string, modifiers: string[] = [], contentsId?: number) => {
    const target = contentsId ? webContents.fromId(contentsId)! : window.webContents
    target.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (keyCode.length === 1 && modifiers.length === 0) {
      target.sendInputEvent({ type: 'char', keyCode })
    }
    if (keyCode === 'Enter') {
      target.sendInputEvent({ type: 'char', keyCode: '\r' })
    }
    if (!target.isDestroyed()) {
      target.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    }
    // The shortcut can destroy its guest before the next frame.
    await window.webContents.executeJavaScript('new Promise(requestAnimationFrame)')
  })
  ipcMain.handle('smoke:wheel', async (_event, x: number, y: number, deltaY: number, control = false) => {
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers: control ? 2 : 0 })
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  if (!inlineWidget && !googlePasskeys && !botChat) {
    await assertUntrustedProfileCaller(process.env.JAZ_BROWSER_SMOKE_DIR!)
    await exerciseBrowserPopups(openedURLs)
  }
  if (!googlePasskeys) {
    app.on('web-contents-created', (_event, contents) => {
      contents.on('did-create-window', (popup, { url }) => {
        popupURLs.push(url)
        popup.destroy()
      })
    })
  }
  ipcMain.handle('smoke:capture', async (_event, name = 'browser') => {
    if (!/^[a-z-]+$/.test(name)) {
      throw new Error('Invalid screenshot name')
    }
    const screenshot = await window.webContents.capturePage()
    await writeFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, name + '.png'), screenshot.toPNG())
  })
  const fileDownload = new Promise<string>((resolve, reject) => {
    session.defaultSession.once('will-download', (_event, item) => {
      const name = basename(item.getFilename())
      const path = join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'download-' + name)
      item.setSavePath(path)
      item.once('done', async (_event, state) => {
        try {
          if (state !== 'completed' || !(await readFile(path)).equals(await readFile(join(process.env.JAZ_BROWSER_SMOKE_DIR!, name)))) throw new Error('Downloaded file differs from its source')
          resolve(name)
        } catch (error) {
          reject(error)
        }
      })
    })
  })
  ipcMain.handle('smoke:file-download', () => fileDownload)
  ipcMain.handle('smoke:reduced-motion', (_event, reduce: boolean) => window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] }))
  ipcMain.handle('smoke:resize', (_event, width: number, height: number) => {
    window.setContentSize(width, height)
  })
  ipcMain.handle('smoke:drop-folder', async (_event, x: number, y: number) => {
    const folder = join(process.env.JAZ_BROWSER_SMOKE_DIR!, 'Folder fixture')
    await mkdir(join(folder, 'nested'), { recursive: true })
    await writeFile(join(folder, 'nested', 'brief.txt'), 'summary')
    await writeFile(join(folder, '.env'), 'private')
    const data = { items: [], files: [folder], dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await window.webContents.debugger.sendCommand('Input.dispatchDragEvent', { type, x, y, data })
    }
    return folder
  })
  ipcMain.on('smoke:result', (_event, result) => {
    if (enforceHidden && BrowserWindow.getAllWindows().some((window) => window.isVisible() || window.isFocused())) {
      throw new Error('Hidden smoke test showed or focused a window')
    }
    console.log(JSON.stringify(result))
    server.close()
    secureServer.close()
    app.exit(result.ok ? 0 : 1)
  })
  await window.loadURL(`http://127.0.0.1:${address.port}?timeout=${timeout}&suite=${encodeURIComponent(process.env.JAZ_BROWSER_SMOKE_SUITE || '')}`)
  window.webContents.debugger.attach('1.3')
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
})
setTimeout(() => app.exit(2), timeout + 10000)
