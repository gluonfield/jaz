import { app, BrowserWindow, WebContentsView, dialog, ipcMain, type BaseWindow, type MessageBoxOptions } from 'electron'

import { exerciseHybridPopup } from './hybrid-fixture'

export function installPasskeyFixtures(): void {
  let pending = 0
  let recoveries = 0
  dialog.showMessageBox = async (parent: BaseWindow | MessageBoxOptions, options?: MessageBoxOptions) => {
    if (!(parent instanceof BrowserWindow) || !options) throw new Error('Missing passkey prompt parent')
    const account = options.buttons?.indexOf('Example account') ?? -1
    if (account >= 0) return { response: account, checkboxChecked: false }
    const popup = parent.contentView.children.findLast((view): view is WebContentsView =>
      view instanceof WebContentsView && Boolean(URL.parse(view.webContents.getURL())?.searchParams.has('popup-passkey')))
    const choice = popup && new URL(popup.webContents.getURL()).searchParams.get('popup-passkey')
    if (choice && !options.buttons?.includes('Pending account')) {
      if (options.buttons?.[options.defaultId!] !== 'Try Another Way' || options.cancelId !== options.defaultId ||
        options.buttons?.[1] !== 'Open & Import Cookies' || !options.detail?.includes('password')) {
        throw new Error('The default passkey action must keep sign-in on the site')
      }
    }
    if (choice?.startsWith('qr-')) recoveries++
    if (choice === 'browser' || (choice === 'account-first' && !options.buttons?.includes('Pending account'))) {
      return { response: 1, checkboxChecked: false }
    }
    if (choice === 'cancel' || choice === 'qr-off') return { response: 0, checkboxChecked: false }
    if (choice === 'navigate') void popup!.webContents.loadURL('https://accounts.google.com/?navigated')
    const signal = options.signal
    if (!signal) throw new Error('WebAuthn sheet cannot be dismissed')
    pending++
    await new Promise(resolve => signal.addEventListener('abort', resolve))
    pending--
    return { response: 1, checkboxChecked: false }
  }
  ipcMain.on('smoke:result', () => {
    if (pending) throw new Error('WebAuthn sheet remained open after requests settled')
  })
  app.on('browser-window-created', (_event, window) => {
    window.on('show', () => { throw new Error('Passkey smoke test showed a window') })
  })
  app.on('web-contents-created', (_event, contents) => {
    contents.on('did-finish-load', async () => {
      const query = URL.parse(contents.getURL())?.searchParams
      if (query?.has('navigated')) {
        await contents.executeJavaScript(`window.opener.postMessage('navigated', '*')`)
        return
      }
      const transport = query?.get('authenticator')
      if (!query?.has('popup-passkey') && transport !== 'internal' && transport !== 'usb') return
      const cdp = contents.debugger
      if (!cdp.isAttached()) cdp.attach('1.3')
      await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
      if (query?.has('popup-passkey')) {
        if (process.env.JAZ_BROWSER_SMOKE_HYBRID === '1') {
          const choice = query.get('popup-passkey')!
          const before = recoveries
          await exerciseHybridPopup(contents, choice)
          const expected = choice === 'qr-off' || choice === 'qr-recover' ? 1 : 0
          if (recoveries - before !== expected) throw new Error('Unexpected WebAuthn recovery prompt for ' + choice)
          return
        }
        const accountFirst = query.get('popup-passkey') === 'account-first'
        if (accountFirst) {
          // Deliver Electron's chooser before the platform probe reports unavailable.
          contents.session.emit('select-webauthn-account', {}, {
            frame: contents.mainFrame,
            relyingPartyId: 'google.com',
            accounts: [{ name: 'Pending account', credentialId: 'AQ' }],
          }, () => {})
          if (!pending) throw new Error('Missing account chooser')
        }
        await contents.executeJavaScript(`
          void navigator.credentials.get({
            signal: AbortSignal.timeout(${accountFirst ? 500 : 3000}),
            publicKey: {
              challenge: new Uint8Array(32), rpId: 'google.com',
              allowCredentials: [{ type: 'public-key', id: new Uint8Array(16), transports: ['internal', 'hybrid'] }],
            },
          }).then(() => 'signed in', error => error.name).then(result => {
            window.opener.postMessage(result, '*')
          })
        `)
        return
      }
      await cdp.sendCommand('WebAuthn.disable')
      await cdp.sendCommand('WebAuthn.enable', { enableUI: false })
      await cdp.sendCommand('WebAuthn.addVirtualAuthenticator', {
        options: { protocol: 'ctap2', transport, hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
      })
      await contents.executeJavaScript('document.title = "Authenticator ready"')
    })
  })
}
