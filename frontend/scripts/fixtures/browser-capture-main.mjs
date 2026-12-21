import { Buffer } from 'node:buffer'
import console from 'node:console'
import { createServer } from 'node:http'
import { join } from 'node:path'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, nativeImage, webContents } from 'electron'

// Drives the real browser command handler against a webview in a hidden window
// and prints where the page is painted after captures that stall or overlap,
// and what clipped captures show.
const [output] = process.argv.slice(2)
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('force-device-scale-factor', '2')
app.setPath('userData', join(output, 'profile'))

const page = (color) => `<!doctype html><style>
  html { overflow: hidden }
  body { margin: 0; height: 3000px; background: ${color} }
  div { position: absolute; top: 900px; left: 100px; width: 200px; height: 100px; background: rgb(255, 0, 255) }
  i { position: fixed; right: 0; bottom: 0; width: 40px; height: 40px; background: rgb(255, 0, 0) }
</style><div></div><i></i>`
const PAGES = { '/host': '<!doctype html><body style="margin:0">', '/blue': page('rgb(0, 0, 255)'), '/lime': page('rgb(0, 255, 0)') }
const SMALL = { format: 'jpeg', quality: 40, clip: { x: 0, y: 0, width: 1000, height: 700, scale: 0.26 } }

// Displays shift the exact values, so a color is known by which channels it fills.
const COLORS = { '001': 'blue', '010': 'lime', '101': 'magenta', '100': 'red' }

function pixels(image) {
  const { width, height } = image.getSize()
  const bitmap = image.toBitmap()
  const at = (x, y) => {
    const [b, g, r] = bitmap.subarray((y * width + x) * 4)
    return COLORS[[r, g, b].map((value) => (value > 127 ? 1 : 0)).join('')]
  }
  return { width, height, at }
}

async function run() {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    response.end(PAGES[request.url] ?? '')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const { installBrowserControl } = await import(pathToFileURL(join(output, 'browserControl.mjs')).href)
  await app.whenReady()
  installBrowserControl()
  const window = new BrowserWindow({
    show: false,
    focusable: false,
    width: 800,
    height: 600,
    webPreferences: { webviewTag: true, nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  })
  await window.loadURL(`http://127.0.0.1:${port}/host`)
  const host = (code) => window.webContents.executeJavaScript(code)
  // Opens the blue page in a fresh webview, so one scenario cannot leave its state to the next.
  const open = async () => {
    const id = await host(`new Promise((resolve) => {
      document.body.innerHTML = '<webview id="view" style="width:600px;height:400px" src="http://127.0.0.1:${port}/blue"></webview>'
      view.addEventListener('did-stop-loading', () => resolve(view.getWebContentsId()), { once: true })
    })`)
    const command = (method, params) => host(`require('electron').ipcRenderer.invoke('jaz:browser-command', ${JSON.stringify({ webContentsId: id, method, params })})`)
    return { guest: webContents.fromId(id), command }
  }
  // Waits for the pane to paint `color`, then finds where the page's bottom right corner is painted.
  const corner = async (color) => {
    for (;;) {
      const image = await window.webContents.capturePage({ x: 0, y: 0, width: 600, height: 400 }, { stayHidden: true })
      const { width, height, at } = pixels(image)
      if (at(2, 2) !== color) continue
      for (let y = height - 1; y >= 0; y -= 1) {
        for (let x = width - 1; x >= 0; x -= 1) {
          if (at(x, y) === 'red') return [(x + 1) / 2, (y + 1) / 2]
        }
      }
    }
  }

  const overlapped = async () => {
    const { guest, command } = await open()
    await Promise.all([command('Page.captureScreenshot', SMALL), command('Page.captureScreenshot', SMALL)])
    await guest.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    return corner('blue')
  }

  // A hidden page draws no frames, so its capture is still waiting when a new site replaces the renderer.
  const stalled = async () => {
    const { command } = await open()
    await host("view.style.visibility = 'hidden'")
    void command('Page.captureScreenshot', SMALL).catch(() => {})
    await command('Jaz.navigate', { url: `http://localhost:${port}/lime` })
    await host("view.style.visibility = 'visible'")
    return corner('lime')
  }

  const clips = async () => {
    const { guest, command } = await open()
    const capture = async (params) => {
      try {
        const { data } = await command('Page.captureScreenshot', params)
        const { width, height, at } = pixels(nativeImage.createFromBuffer(Buffer.from(data, 'base64')))
        return { width, height, first: at(4, 4), last: at(width - 5, height - 5) }
      } catch (error) {
        return error.message.replace(/^.*Error: /, '')
      }
    }
    await guest.executeJavaScript('scrollTo(0, 800)')
    const result = {
      whole: await capture({ format: 'png' }),
      scaled: await capture({ clip: { x: 100.2, y: 900.2, width: 200, height: 100, scale: 0.5 } }),
      partlyVisible: await capture({ clip: { x: 500, y: 1100, width: 300, height: 300, scale: 1 } }),
      outside: await capture({ clip: { x: 0, y: 0, width: 200, height: 100, scale: 1 } }),
      beyond: await capture({ captureBeyondViewport: true }),
    }
    guest.setZoomFactor(1.25)
    await guest.executeJavaScript('new Promise((resolve) => { const ready = () => devicePixelRatio === 2.5 ? (scrollTo(0, 800), requestAnimationFrame(resolve)) : setTimeout(ready, 10); ready() })')
    return { ...result, zoomed: await capture({ clip: { x: 125, y: 1125, width: 250, height: 125, scale: 1 } }) }
  }

  const result = { overlapped: await overlapped(), stalled: await stalled(), clips: await clips() }
  console.log(JSON.stringify({ result, seen: window.isVisible() || window.isFocused() }))
}

const timeout = setTimeout(() => app.exit(1), 20_000)
run().then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
}).finally(() => clearTimeout(timeout))
