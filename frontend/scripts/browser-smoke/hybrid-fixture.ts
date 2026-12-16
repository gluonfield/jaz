import { app, BrowserWindow, nativeImage, type Session, type WebContents } from 'electron'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { create } from 'qrcode'

let enabled = false

// Substitute the Electron boundary so hidden checks never request Bluetooth access.
export function configureHybridFixture(browser: Session) {
  Object.defineProperty(browser, 'enableWebAuthnHybrid', {
    value: process.env.JAZ_BROWSER_SMOKE_HYBRID ? () => { enabled = true } : undefined,
  })
}

async function concurrentRegistration(contents: WebContents) {
  const error = await contents.executeJavaScript(`
    navigator.credentials.create({
      signal: AbortSignal.timeout(1000),
      publicKey: {
        challenge: new Uint8Array(32),
        rp: { name: 'Example' },
        user: { id: new Uint8Array(16), name: 'Example', displayName: 'Example' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      },
    }).then(() => 'unexpected registration', error => error.name)
  `)
  assert.equal(error, 'OperationError')
}

function chooseAccount(contents: WebContents, name: string) {
  return new Promise<string | undefined>(resolve => {
    contents.session.emit('select-webauthn-account', {}, {
      frame: contents.mainFrame, relyingPartyId: 'google.com', accounts: [{ name, credentialId: 'AQ' }],
    }, resolve)
  })
}

async function checkSheet(parent: BrowserWindow, sheet: BrowserWindow, qr: string) {
  assert.equal(sheet.getParentWindow(), parent)
  assert(!sheet.isVisible() && !sheet.isFocused(), 'Expected a hidden in-app QR sheet')
  const view = sheet.webContents
  await once(view, 'did-finish-load')
  assert(!view.getURL().includes(qr))
  const url = await view.executeJavaScript(`(async () => {
    const image = document.querySelector('img')
    if (!image.naturalWidth) await new Promise(resolve => image.addEventListener('load', resolve, { once: true }))
    if (image.getBoundingClientRect().bottom >= document.querySelector('button').getBoundingClientRect().top) {
      throw new Error('Cancel overlaps the QR code')
    }
    return image.src
  })()`)
  const image = nativeImage.createFromDataURL(url)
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
}

export async function exerciseHybridPopup(contents: WebContents, choice: string) {
  assert(enabled, 'The browser did not opt in to Hybrid')
  const browser = contents.session
  const frame = contents.mainFrame
  const finish = () => browser.emit('webauthn-hybrid-end', {}, frame)
  const report = (result: string) => contents.executeJavaScript(`window.opener.postMessage(${JSON.stringify(result)}, '*')`)
  await contents.executeJavaScript(`
    void navigator.credentials.get({
      signal: AbortSignal.timeout(4000),
      publicKey: {
        challenge: new Uint8Array(32), rpId: 'google.com',
        allowCredentials: [{ type: 'public-key', id: new Uint8Array(16), transports: ['hybrid', 'usb'] }],
      },
    }).catch(() => {})
  `)
  if (choice === 'account-pending') {
    let settled = false
    const selection = chooseAccount(contents, 'Pending account').then(() => { settled = true })
    await concurrentRegistration(contents)
    assert(!settled, 'Concurrent registration dismissed the account picker')
    finish()
    await selection
    return report('dismissed')
  }

  const cancel = Promise.withResolvers<void>()
  let cancellations = 0
  const emit = (qr: string) => browser.emit('webauthn-hybrid', {}, frame, 'google.com', qr, true, () => {
    cancellations++
    cancel.resolve()
  })
  if (!choice.startsWith('qr-')) {
    emit('')
    if (choice === 'navigate') return
    await cancel.promise
    return report('cancelled')
  }

  const qr = 'FIDO:/' + '1234567890'.repeat(17)
  const created = once(app, 'browser-window-created')
  if (choice === 'qr-recover') emit('')
  emit(qr)
  const [, sheet] = await created
  await checkSheet(BrowserWindow.fromWebContents(contents)!, sheet, qr)
  const closed = once(sheet, 'closed')
  if (choice === 'qr-navigate') {
    await contents.loadURL('https://accounts.google.com/?navigated')
    assert(sheet.isDestroyed())
    return
  }
  if (choice === 'qr-account') {
    assert.equal(await chooseAccount(contents, 'Example account'), 'AQ')
  } else if (choice === 'qr-complete' || choice === 'qr-recover') {
    await concurrentRegistration(contents)
    assert(!sheet.isDestroyed(), 'Concurrent registration dismissed the sign-in prompt')
    finish()
  } else if (choice === 'qr-off') {
    emit('')
  } else if (choice === 'qr-crash') {
    sheet.webContents.emit('preload-error', {}, 'passkeyDialog.js', new Error('Cannot load preload'))
  } else {
    await sheet.webContents.executeJavaScript('document.querySelector("button").click()')
  }
  await closed
  const expectCancel = ['qr-off', 'qr-crash', 'qr-cancel'].includes(choice)
  if (expectCancel) await cancel.promise
  assert.equal(cancellations, Number(expectCancel))
  return report(expectCancel ? 'cancelled' : 'finished')
}
