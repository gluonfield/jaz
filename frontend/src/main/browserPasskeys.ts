import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, webContents, type MessageBoxOptions, type Session, type WebContents, type WebFrameMain } from 'electron'
import { BROWSER_PASSKEY_FALLBACK_CHANNEL as channel, googlePasskeyDestination } from '@shared/preview'
import { isTrustedRendererURL } from '@main/permissions'
import { MAC_KEYCHAIN_ACCESS_GROUP } from '@main/secretStore'

const prompts = new WeakMap<WebFrameMain, AbortController>()

async function ask(sender: WebContents, frame: WebFrameMain, options: MessageBoxOptions) {
  const parent = BrowserWindow.fromWebContents(sender.hostWebContents ?? sender)
  if (!parent) return
  const controller = new AbortController()
  const dismiss = () => controller.abort()
  prompts.get(frame)?.abort()
  prompts.set(frame, controller)
  sender.once('destroyed', dismiss)
  sender.once('did-navigate', dismiss)
  sender.once('render-process-gone', dismiss)
  try {
    const { response } = await dialog.showMessageBox(parent, { ...options, signal: controller.signal })
    if (!controller.signal.aborted) return response
  } catch {
    if (!controller.signal.aborted) console.warn('Could not present WebAuthn dialog')
  } finally {
    sender.removeListener('destroyed', dismiss)
    sender.removeListener('did-navigate', dismiss)
    sender.removeListener('render-process-gone', dismiss)
    if (prompts.get(frame) === controller) prompts.delete(frame)
  }
}

export function configureBrowserPasskeys(browser: Session, preload: string, ownerOf: (sender: WebContents) => WebContents | null): boolean {
  if (process.platform !== 'darwin') return false

  browser.on('select-webauthn-account', async (_event, { frame, accounts, relyingPartyId }, choose) => {
    let selection: string | undefined
    try {
      if (!frame || frame.isDestroyed() || frame.detached || !accounts.length) return
      const sender = webContents.fromFrame(frame)
      if (!sender || !ownerOf(sender)) return
      const index = await ask(sender, frame, {
        message: `Choose an account for ${relyingPartyId}`,
        buttons: [...accounts.map((a, i) => a.name || a.displayName || `Account ${i + 1}`), 'Cancel'],
        cancelId: accounts.length,
      })
      if (index !== undefined && !frame.isDestroyed() && !frame.detached) selection = accounts[index]?.credentialId
    } finally {
      choose(selection)
    }
  })

  const browserApp = app as typeof app & { enableWebAuthnBrowserAuthenticator?: () => boolean }
  if (browserApp.enableWebAuthnBrowserAuthenticator?.()) return false

  // Chromium checks the executable's keychain group and Secure Enclave before offering Touch ID.
  if (existsSync(join(process.resourcesPath, '..', 'embedded.provisionprofile'))) {
    app.configureWebAuthn({ touchID: { keychainAccessGroup: MAC_KEYCHAIN_ACCESS_GROUP } })
  }
  browser.registerPreloadScript({ type: 'frame', filePath: preload })

  ipcMain.on(channel, ({ senderFrame }) => {
    if (senderFrame) prompts.get(senderFrame)?.abort()
  })
  ipcMain.handle(channel, async ({ sender, senderFrame: frame }) => {
    if (sender.isDestroyed() || sender.session !== browser || frame !== sender.mainFrame) return false
    // Chromium may already be asking for a credential when the availability probe resolves.
    if (prompts.has(frame)) return false
    const owner = ownerOf(sender)
    const host = owner?.hostWebContents
    if (!owner || owner.session !== browser || !host || host.isDestroyed() || !isTrustedRendererURL(host.getURL())) return false
    const page = URL.parse(sender.getURL())
    if (page?.protocol !== 'https:') return false

    // A federated popup needs its opener's session. Restart at the site, never replay the challenge URL.
    const opener = URL.parse(owner.getURL())
    const destination = sender !== owner && opener?.protocol === 'https:'
      ? opener.origin + '/'
      : googlePasskeyDestination(page.href, sender.getTitle()) ?? page.origin + '/'
    const response = await ask(sender, frame, {
      message: `Sign in to ${page.host}`,
      detail: `If you have a security key for this site, insert and touch it. For Touch ID, restart sign-in at ${new URL(destination).host} in your browser, then import cookies in Jaz.`,
      buttons: ['Open in Browser', 'Cancel'],
      cancelId: 1,
      defaultId: 1,
    })
    if (response === undefined) return false
    if (response !== 0) return true
    try {
      await shell.openExternal(destination)
    } catch {
      if (frame.isDestroyed() || frame.detached || prompts.has(frame)) return true
      await ask(sender, frame, {
        message: 'Could not open your browser',
        detail: `Visit ${destination} in your browser to sign in.`,
      })
      return true
    }
    if (!owner.isDestroyed() && !host.isDestroyed() && isTrustedRendererURL(host.getURL())) host.send(channel, owner.id)
    return true
  })
  return true
}
