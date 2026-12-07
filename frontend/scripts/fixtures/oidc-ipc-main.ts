import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import { createConnectionSession } from '@main/connectionSession'
import { createOidcCallbackGate } from '@main/oidcProtocol'
import type { SessionDocument } from '@shared/connectionSession'

if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
const output = dirname(process.argv[1])
app.setPath('userData', join(output, 'profile'))

const rendererPath = join(output, 'Jaz renderer.html')
const server = createServer((request, response) => {
  if (request.url === '/aborted') {
    response.writeHead(204).end()
    return
  }
  response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Jaz fixture</title>')
})

async function run() {
  await app.whenReady()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  const connection = createConnectionSession({
    rendererPath,
    startLocal: async () => { throw new Error('Unexpected backend startup') },
    stopConsumers: () => {},
  })
  const preload = join(output, 'index.cjs')
  const makeWindow = () => new BrowserWindow({
    show: false,
    focusable: false,
    webPreferences: { preload, sandbox: false, nodeIntegrationInSubFrames: true, webviewTag: true },
  })
  const owner = makeWindow()
  const secondary = makeWindow()
  const unattached = makeWindow()
  connection.attach(owner, true)
  connection.attach(secondary)
  const gate = createOidcCallbackGate()
  gate.registerBegin(ipcMain, connection.authorizeOwner, () => owner)
  const begin = 'window.jaz.beginOidcSignIn()'
  const readSession = 'Promise.resolve().then(() => window.jaz.connectionSession.read())'
  const invoke = (contents: WebContents) => contents.executeJavaScript(begin) as Promise<{ redirectUri: string }>
  const read = (contents: WebContents) => contents.executeJavaScript(readSession) as Promise<SessionDocument | null>

  try {
    for (const kind of ['file', 'dev']) {
      if (kind === 'dev') {
        process.env.ELECTRON_RENDERER_URL = origin
        await owner.loadURL(origin + '/settings/cloud')
      } else {
        await owner.loadFile(rendererPath, { hash: '/settings/cloud', search: 'view=workspaces' })
      }
      const first = await read(owner.webContents)
      assert.ok(first?.owner)
      const route = kind === 'dev' ? '/settings/cloud?view=accounts#active' : '?view=accounts#/settings/cloud'
      await owner.webContents.executeJavaScript(`history.pushState({}, '', ${JSON.stringify(route)})`)
      assert.equal((await read(owner.webContents))?.document, first.document)

      const currentURL = owner.webContents.getURL()
      await assert.rejects(owner.loadURL(origin + '/aborted'))
      assert.equal(owner.webContents.getURL(), currentURL)
      assert.match((await invoke(owner.webContents)).redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
      assert.equal((await read(owner.webContents))?.document, first.document)
      gate.clear()

      const loaded = once(owner.webContents, 'did-finish-load')
      owner.webContents.reload()
      await loaded
      const reloaded = await read(owner.webContents)
      assert.ok(reloaded?.owner)
      assert.notEqual(reloaded.document, first.document)
      const stale = JSON.stringify({ operation: 'clear', document: first.document, error: null })
      await assert.rejects(owner.webContents.executeJavaScript(`Promise.resolve().then(() => window.jaz.connectionSession.update(${stale}))`), /current app document/)
      assert.match((await invoke(owner.webContents)).redirectUri, /\/auth\/callback$/)
      gate.clear()
    }

    await secondary.loadURL(origin + '/apps/board')
    assert.equal((await read(secondary.webContents))?.owner, false)
    await assert.rejects(invoke(secondary.webContents), /Only the connection owner/)
    await unattached.loadURL(origin)
    assert.equal(await read(unattached.webContents), null)
    await assert.rejects(invoke(unattached.webContents), /current app document/)

    const beforeFrame = await read(owner.webContents)
    await owner.webContents.executeJavaScript(`new Promise((resolve) => {
      const frame = document.createElement('iframe')
      frame.onload = () => resolve()
      frame.src = '/frame'
      document.body.append(frame)
    })`)
    const frame = owner.webContents.mainFrame.frames[0]
    await assert.rejects(frame.executeJavaScript(begin), /trusted Jaz window/)
    await assert.rejects(frame.executeJavaScript(readSession), /trusted Jaz window/)

    assert.equal((await read(owner.webContents))?.document, beforeFrame?.document)

    const attached = new Promise<WebContents>((resolve) => {
      owner.webContents.once('did-attach-webview', (_event, guest) => {
        guest.once('dom-ready', () => resolve(guest))
      })
    })
    await owner.webContents.executeJavaScript(`(() => {
      const view = document.createElement('webview')
      view.setAttribute('webpreferences', 'sandbox=no')
      view.preload = ${JSON.stringify(pathToFileURL(preload).href)}
      view.src = '/embedded'
      document.body.append(view)
    })()`)
    const guest = await attached
    await assert.rejects(invoke(guest), /trusted Jaz window/)
    await assert.rejects(read(guest), /trusted Jaz window/)

    await owner.loadURL(origin.replace('127.0.0.1', 'localhost') + '/external')
    await assert.rejects(invoke(owner.webContents), /trusted Jaz window/)
    await assert.rejects(read(owner.webContents), /trusted Jaz window/)
    assert.ok([owner, secondary, unattached].every((window) => !window.isVisible() && !window.isFocused()))
  } finally {
    gate.clear()
    owner.destroy()
    secondary.destroy()
    unattached.destroy()
    server.close()
  }
}

run().then(() => app.exit(0), (error: unknown) => {
  console.error(error)
  app.exit(1)
})
