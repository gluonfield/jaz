import console from 'node:console'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow } from 'electron'

// Runs the bundled renderer, wearing the styles a test compiled for it, in a
// hidden, unfocusable offscreen window that can reach nothing but its own
// server, and prints what the driver returns with whether the window was ever
// seen. The default driver runs the page's `window.scenario()`; a test that
// needs real input passes a driver module of its own.
const [output, driver] = process.argv.slice(2)
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.disableHardwareAcceleration()
app.setPath('userData', join(output, 'profile'))

const FILES = { '/renderer.js': 'text/javascript', '/styles.css': 'text/css' }

async function run() {
  const server = createServer(async (request, response) => {
    const type = FILES[request.url]
    const body = type ? await readFile(join(output, request.url)).catch(() => null) : '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><body><script type="module" src="/renderer.js"></script></body>'
    response.writeHead(body ? 200 : 404, { 'Content-Type': type ?? 'text/html' })
    response.end(body ?? '')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  await app.whenReady()
  const window = new BrowserWindow({ show: false, focusable: false, width: 800, height: 600, webPreferences: { offscreen: true, backgroundThrottling: false } })
  window.webContents.session.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !url.startsWith(`${origin}/`) }))
  await window.loadURL(origin)
  window.webContents.debugger.attach()
  await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  })
  const drive = driver ? (await import(pathToFileURL(driver).href)).default : (page) => page.webContents.executeJavaScript('window.scenario()')
  const result = await drive(window)
  console.log(JSON.stringify({ result, seen: window.isVisible() || window.isFocused() }))
}

const timeout = setTimeout(() => app.exit(1), 15_000)
run().then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
}).finally(() => clearTimeout(timeout))
