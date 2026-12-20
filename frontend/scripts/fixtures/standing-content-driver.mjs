import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { nativeImage } from 'electron'

// Serves every image of the thread's folder once the page lets it through.
export default async function drive(window) {
  const { debugger: devtools, session } = window.webContents
  const page = (script) => window.webContents.executeJavaScript(script)
  const picture = nativeImage.createFromBitmap(Buffer.alloc(640 * 320 * 4, 180), { width: 640, height: 320 }).toPNG().toString('base64')
  const { origin } = new URL(window.webContents.getURL())
  session.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !url.startsWith(`${origin}/`) && !url.includes('/file?') }))
  devtools.on('message', async (_event, method, { requestId, request }) => {
    if (method !== 'Fetch.requestPaused') return
    await page(`window.picture(${JSON.stringify(new URL(request.url).searchParams.get('path'))})`)
    await devtools.sendCommand('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }], body: picture }).catch(() => {})
  })
  await devtools.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*/file?*' }] })
  return page('window.scenario()')
}
