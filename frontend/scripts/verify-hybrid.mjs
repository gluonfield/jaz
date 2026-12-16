import { app, BrowserWindow, session } from 'electron'
import assert from 'node:assert/strict'
import console from 'node:console'
import process from 'node:process'
import { once } from 'node:events'
import { setImmediate, setTimeout } from 'node:timers'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { join } from 'node:path'

app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('use-mock-keychain')
const root = fileURLToPath(new URL('../../runs/mac-passkeys/', import.meta.url))
mkdirSync(root, { recursive: true })
app.setPath('userData', mkdtempSync(join(root, 'hybrid-')))
setTimeout(() => {
  console.error('Timed out verifying native WebAuthn discovery and cancellation')
  app.exit(1)
}, 15000)

app.whenReady().then(async () => {
  assert.equal(process.versions.electron, '45.3.4')
  assert.equal(process.versions.chrome, '156.0.8078.100')
  const browser = session.fromPartition('hybrid-check')
  assert.equal(typeof browser.enableWebAuthnHybrid, 'function', 'Runtime lacks the Hybrid passkey patch')
  browser.enableWebAuthnHybrid()
  browser.protocol.handle('https', () => new globalThis.Response('<title>Passkeys</title>', { headers: { 'Content-Type': 'text/html' } }))
  const window = new BrowserWindow({ show: false, focusable: false, webPreferences: { session: browser, sandbox: true } })
  window.on('show', () => app.exit(1))
  window.on('focus', () => app.exit(1))
  const page = window.webContents
  await window.loadURL('https://passkey.example.test/')
  page.debugger.attach()
  await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  // An internal-only assertion exercises real discovery and cancellation without requesting Bluetooth access.
  const end = once(browser, 'webauthn-hybrid-end')
  const prompt = once(browser, 'webauthn-hybrid')
  const result = page.executeJavaScript(`
    navigator.credentials.get({ publicKey: {
      challenge: new Uint8Array(32),
      allowCredentials: [{ type: 'public-key', id: new Uint8Array(16), transports: ['internal'] }],
    }}).then(() => 'unexpected credential', error => error.name)
  `)
  const [, frame, rpId, qr, usb, cancel] = await prompt
  assert.equal(frame, page.mainFrame)
  assert.equal(rpId, 'passkey.example.test')
  assert(qr === '', 'Internal-only request unexpectedly offered a phone QR')
  assert.equal(usb, false)
  setImmediate(cancel)
  assert.equal(await result, 'NotAllowedError')
  assert.equal((await end)[1], frame)
  app.exit(0)
}).catch(error => {
  console.error(error.message)
  app.exit(1)
})
