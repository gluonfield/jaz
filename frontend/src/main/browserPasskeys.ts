import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, webContents, type MessageBoxOptions, type Session, type WebContents } from 'electron'
import { BROWSER_PASSKEY_FALLBACK_CHANNEL as channel, googlePasskeyDestination } from '@shared/preview'
import { isTrustedRendererURL } from '@main/permissions'
import { MAC_KEYCHAIN_ACCESS_GROUP } from '@main/secretStore'

export function configureBrowserPasskeys(browser: Session, preload: string, ownerOf: (sender: WebContents) => WebContents | null): boolean {
  if (process.platform !== 'darwin') return false
  const browserApp = app as typeof app & { enableWebAuthnBrowserAuthenticator?: () => boolean }
  if (browserApp.enableWebAuthnBrowserAuthenticator?.()) return false

  // Chromium checks the executable's keychain group and Secure Enclave before offering Touch ID.
  if (existsSync(join(process.resourcesPath, '..', 'embedded.provisionprofile'))) {
    app.configureWebAuthn({ touchID: { keychainAccessGroup: MAC_KEYCHAIN_ACCESS_GROUP } })
  }
  browser.registerPreloadScript({ type: 'frame', filePath: preload })

  const prompts = new WeakMap<WebContents, { id?: string; controller: AbortController }>()
  async function ask(sender: WebContents, options: MessageBoxOptions, id?: string) {
    const parent = BrowserWindow.fromWebContents(sender.hostWebContents ?? sender)
    if (!parent) return
    const controller = new AbortController()
    const dismiss = () => controller.abort()
    prompts.get(sender)?.controller.abort()
    prompts.set(sender, { id, controller })
    sender.once('destroyed', dismiss)
    sender.once('did-navigate', dismiss)
    sender.once('render-process-gone', dismiss)
    try {
      const { response } = await dialog.showMessageBox(parent, { ...options, signal: controller.signal })
      if (!controller.signal.aborted) return response
    } catch {
      return options.cancelId
    } finally {
      sender.removeListener('destroyed', dismiss)
      sender.removeListener('did-navigate', dismiss)
      sender.removeListener('render-process-gone', dismiss)
      if (prompts.get(sender)?.controller === controller) prompts.delete(sender)
    }
  }

  browser.on('select-webauthn-account', async (_event, { frame, accounts, relyingPartyId }, choose) => {
    let selection: string | undefined
    try {
      if (!frame || frame.isDestroyed() || !accounts.length) return
      const sender = webContents.fromFrame(frame)
      if (!sender || !ownerOf(sender)) return
      const index = await ask(sender, {
        message: `Choose an account for ${relyingPartyId}`,
        buttons: [...accounts.map((a, i) => a.name || a.displayName || `Account ${i + 1}`), 'Cancel'],
        cancelId: accounts.length,
      }, prompts.get(sender)?.id)
      if (index !== undefined && !frame.isDestroyed() && !frame.detached) selection = accounts[index]?.credentialId
    } finally {
      choose(selection)
    }
  })

  ipcMain.on(channel, ({ sender }, id: string) => {
    const prompt = prompts.get(sender)
    if (prompt && (prompt.id === undefined || prompt.id === id)) prompt.controller.abort()
  })
  ipcMain.handle(channel, async ({ sender, senderFrame }, id: string) => {
    if (sender.isDestroyed() || sender.session !== browser || senderFrame !== sender.mainFrame) return false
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
    const response = await ask(sender, {
      message: `Sign in to ${page.host}`,
      detail: `If you have a security key for this site, insert and touch it. For Touch ID, restart sign-in at ${new URL(destination).host} in your browser, then import cookies in Jaz.`,
      buttons: ['Open in Browser', 'Cancel'],
      cancelId: 1,
      defaultId: 1,
    }, id)
    if (response !== 0) return response !== undefined
    try {
      await shell.openExternal(destination)
    } catch {
      if (!sender.isDestroyed()) await ask(sender, {
        message: 'Could not open your browser',
        detail: `Visit ${destination} in your browser to sign in.`,
      }, id)
      return true
    }
    if (!host.isDestroyed() && isTrustedRendererURL(host.getURL())) host.send(channel, owner.id)
    return true
  })
  return true
}
