import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import console from 'node:console'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { URL } from 'node:url'
import { app, BrowserWindow, nativeImage } from 'electron'

const output = process.argv[2]
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.disableHardwareAcceleration()
app.setPath('userData', join(output, 'profile'))

function png(size) {
  return nativeImage.createFromBitmap(Buffer.alloc(size * size * 4, 255), { width: size, height: size }).toPNG()
}

async function run() {
  const script = await readFile(join(output, 'renderer.js'))
  const server = createServer((request, response) => {
    const path = request.url
    if (path === '/renderer.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      return response.end(script)
    }
    if (path === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      return response.end('<!doctype html><body><script defer src="/renderer.js"></script></body>')
    }
    if (path === '/missing.png' || path === '/cached.png' || path === '/direct.png') {
      response.writeHead(path === '/missing.png' ? 404 : 200, { 'Content-Type': 'image/png' })
      return response.end(png(path === '/cached.png' ? 32 : 16))
    }
    response.writeHead(404)
    return response.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  await app.whenReady()
  const window = new BrowserWindow({ show: false, focusable: false, webPreferences: { offscreen: true, backgroundThrottling: false } })
  window.webContents.session.webRequest.onBeforeRequest({ urls: ['https://*.example/*', 'https://www.google.com/s2/*'] }, ({ url }, done) => {
    const { hostname, searchParams } = new URL(url)
    const label = (searchParams.get('domain') ?? hostname).split('.')[0]
    const file = hostname === 'www.google.com' || hostname === 'direct.example' ? label + '.png' : 'site-miss'
    done({ redirectURL: `${origin}/${file}` })
  })
  await window.loadURL(origin)
  const result = await window.webContents.executeJavaScript(`(async () => {
    const missing = () => document.querySelector('#missing [aria-hidden]');
    const width = (id) => {
      const image = document.querySelector('#' + id + ' img');
      return image && getComputedStyle(image).visibility === 'visible' ? image.naturalWidth : 0;
    };
    const deadline = performance.now() + 5_000;
    while (performance.now() < deadline && !(missing() && width('cached') && width('direct'))) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return {
      globe: missing()?.tagName,
      googleMiss: document.getElementById('missing')?.dataset.googleLoad,
      googleHit: document.getElementById('cached')?.dataset.googleLoad,
      cachedWidth: width('cached'),
      directWidth: width('direct'),
    };
  })()`)
  assert.deepEqual(result, { globe: 'svg', googleMiss: '16 hidden', googleHit: '32 hidden', cachedWidth: 32, directWidth: 16 })
  assert.equal(window.isVisible() || window.isFocused(), false)
}

const timeout = setTimeout(() => app.exit(1), 12_000)
run().then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
}).finally(() => clearTimeout(timeout))
