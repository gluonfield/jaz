import console from 'node:console'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { app, BrowserWindow } from 'electron'

// Runs the bundled renderer's `window.scenario()` in a hidden, unfocusable
// offscreen window and prints its result with whether the window was ever seen.
const output = process.argv[2]
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.disableHardwareAcceleration()
app.setPath('userData', join(output, 'profile'))

async function run() {
  const script = await readFile(join(output, 'renderer.js'))
  const server = createServer((request, response) => {
    if (request.url === '/renderer.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      return response.end(script)
    }
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><body><script defer src="/renderer.js"></script></body>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  await app.whenReady()
  const window = new BrowserWindow({ show: false, focusable: false, width: 800, height: 600, webPreferences: { offscreen: true, backgroundThrottling: false } })
  await window.loadURL(`http://127.0.0.1:${server.address().port}`)
  const result = await window.webContents.executeJavaScript('window.scenario()')
  console.log(JSON.stringify({ result, seen: window.isVisible() || window.isFocused() }))
}

const timeout = setTimeout(() => app.exit(1), 15_000)
run().then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
}).finally(() => clearTimeout(timeout))
