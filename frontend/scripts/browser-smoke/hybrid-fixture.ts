import { BrowserWindow, nativeImage, type Session, type WebContents } from 'electron'
import { strict as assert } from 'node:assert'
import { setTimeout as delay } from 'node:timers/promises'
import { create } from 'qrcode'

let enabled = false

// Only substitute the Electron boundary. Never ask macOS to turn on the radio in a hidden test.
export function configureHybridFixture(browser: Session) {
  Object.defineProperty(browser, 'enableWebAuthnHybrid', {
    value: process.env.JAZ_BROWSER_SMOKE_HYBRID ? () => { enabled = true } : undefined,
  })
}

export async function exerciseHybridPopup(contents: WebContents, choice: string) {
  assert(enabled, 'The browser did not opt in to Hybrid')
  const browser = contents.session
  const frame = contents.mainFrame
  const parent = BrowserWindow.fromWebContents(contents)!
  const qr = choice.startsWith('qr-') ? 'FIDO:/' + '1234567890'.repeat(17) : ''
  if (qr) {
    await contents.executeJavaScript(`
      void navigator.credentials.get({
        signal: AbortSignal.timeout(3000),
        publicKey: {
          challenge: new Uint8Array(32), rpId: 'google.com',
          allowCredentials: [{ type: 'public-key', id: new Uint8Array(16), transports: ['hybrid', 'usb'] }],
        },
      }).catch(() => {})
    `)
    await delay(50)
  }
  let cancelled = 0
  const cancel = () => { cancelled++ }
  const emit = (payload: string) => browser.emit('webauthn-hybrid', {}, frame, 'google.com', payload, true, cancel)
  if (choice === 'qr-recover') emit('')
  emit(qr)
  let result = ''
  if (qr) {
    const deadline = Date.now() + 2000
    const child = () => parent.getChildWindows()[0]
    while (!child() && Date.now() < deadline) await delay(10)
    const sheet = child()
    assert(sheet && !sheet.isVisible() && !sheet.isFocused(), 'Expected a hidden in-app QR sheet')
    const view = sheet.webContents
    while (!await view.executeJavaScript('Boolean(document.querySelector("img")?.naturalWidth)')) {
      assert(Date.now() < deadline, 'QR image did not render')
      await delay(10)
    }
    assert(!view.getURL().includes(qr))
    assert(await view.executeJavaScript(`
      document.querySelector('img').getBoundingClientRect().bottom <
        document.querySelector('button').getBoundingClientRect().top
    `), 'Cancel overlaps the QR code')
    const image = nativeImage.createFromDataURL(await view.executeJavaScript('document.querySelector("img").src'))
    const pixels = image.toBitmap()
    const { modules } = create(qr)
    const { width } = image.getSize()
    const center = (n: number) => Math.floor(width * (n + 4.5) / (modules.size + 8))
    const actual = modules.data.map((_, index) => {
      const row = center(Math.floor(index / modules.size))
      const column = center(index % modules.size)
      return Number(pixels[(row * width + column) * 4] < 128)
    })
    assert.deepEqual(actual, modules.data, 'The displayed code must encode the native request')
    const body = await view.executeJavaScript('document.body.innerText')
    assert.match(body, /Use your phone or tablet/)
    assert.match(body, /google\.com/)
    assert.match(body, /security key/)
    assert.doesNotMatch(body, /Open in Browser|FIDO:\//)
    assert(await view.executeJavaScript('!window.jaz && typeof require === "undefined"'))
    if (choice === 'qr-complete') {
      await contents.executeJavaScript(`
        navigator.credentials.create({
          signal: AbortSignal.timeout(100),
          publicKey: {
            challenge: new Uint8Array(32),
            rp: { name: 'Example' },
            user: { id: new Uint8Array(16), name: 'Example', displayName: 'Example' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          },
        }).catch(() => {})
      `)
      assert(!sheet.isDestroyed(), 'A concurrent create request dismissed the sign-in prompt')
    }
    if (choice === 'qr-navigate') {
      await contents.loadURL('https://accounts.google.com/?navigated')
      assert(sheet.isDestroyed())
      return
    }
    if (choice === 'qr-off') {
      emit('')
      result = 'unavailable'
    } else if (choice === 'qr-cancel') {
      await view.executeJavaScript('document.querySelector("button").click()')
      result = 'cancelled'
    } else if (choice === 'qr-account') {
      const selected = await new Promise<string>(resolve => {
        browser.emit('select-webauthn-account', {}, {
          frame, relyingPartyId: 'google.com', accounts: [{ name: 'Example account', credentialId: 'AQ' }],
        }, resolve)
      })
      assert.equal(selected, 'AQ')
      result = 'chosen'
    } else {
      browser.emit('webauthn-hybrid-end', {}, frame)
      result = 'finished'
    }
    while (!sheet.isDestroyed() && Date.now() < deadline) await delay(10)
    assert(sheet.isDestroyed(), 'A settled request left its QR sheet behind')
  }
  if (choice === 'navigate') return
  const expectCancel = !qr || choice === 'qr-cancel' || choice === 'qr-off'
  const until = Date.now() + 1000
  while (expectCancel && !cancelled && Date.now() < until) await delay(10)
  assert.equal(cancelled, Number(expectCancel))
  if (!qr) result = 'cancelled'
  await contents.executeJavaScript(`window.opener.postMessage(${JSON.stringify(result)}, '*')`)
}
