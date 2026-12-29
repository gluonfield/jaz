import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, webContents, type MessageBoxOptions, type Session, type WebContents, type WebFrameMain } from 'electron'
import { BROWSER_PASSKEY_FALLBACK_CHANNEL as channel, googlePasskeyDestination } from '@shared/preview'
import { BROWSER_PAGE_CHANNEL, type BrowserPageEvent } from '@shared/browserPages'
import { isTrustedRendererURL } from '@main/permissions'
import { MAC_KEYCHAIN_ACCESS_GROUP } from '@main/secretStore'
import { showPasskeyDialog, type HybridPrompt } from '@main/passkeyDialog'

type HybridSession = Session & {
  enableWebAuthnHybrid?: () => void
  on(name: 'webauthn-hybrid', listener: (event: unknown, frame: WebFrameMain, rpId: string, qr: string, usb: boolean, cancel: () => void) => void): void
  on(name: 'webauthn-hybrid-end', listener: (event: unknown, frame: WebFrameMain) => void): void
}

const prompts = new WeakMap<WebFrameMain, AbortController>()

function ask(sender: WebContents, frame: WebFrameMain, options: MessageBoxOptions) {
  return present(sender, frame, async (parent, signal) => (await dialog.showMessageBox(parent, { ...options, signal })).response)
}

// Only a user dismissal or a failed dialog cancels the request. Replacement leaves it running.
async function present(
  sender: WebContents,
  frame: WebFrameMain,
  show: (parent: BrowserWindow, signal: AbortSignal) => Promise<number | void>,
): Promise<number | 'cancel' | undefined> {
  const parent = BrowserWindow.fromWebContents(sender.hostWebContents ?? sender)
  if (!parent) return 'cancel'
  const controller = new AbortController()
  const dismiss = () => controller.abort()
  prompts.get(frame)?.abort()
  prompts.set(frame, controller)
  sender.once('destroyed', dismiss)
  sender.once('did-navigate', dismiss)
  sender.once('render-process-gone', dismiss)
  try {
    const response = await show(parent, controller.signal)
    if (!controller.signal.aborted) return response ?? 'cancel'
  } catch {
    if (!controller.signal.aborted) {
      console.warn('Could not present WebAuthn dialog')
      return 'cancel'
    }
  } finally {
    sender.removeListener('destroyed', dismiss)
    sender.removeListener('did-navigate', dismiss)
    sender.removeListener('render-process-gone', dismiss)
    if (prompts.get(frame) === controller) prompts.delete(frame)
  }
}

export function configureBrowserPasskeys(browser: Session, preload: string, ownerOf: (sender: WebContents) => WebContents | null) {
  if (process.platform !== 'darwin') return 'off'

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
      if (typeof index === 'number' && !frame.isDestroyed() && !frame.detached) selection = accounts[index]?.credentialId
    } finally {
      choose(selection)
    }
  })

  const browserApp = app as typeof app & { enableWebAuthnBrowserAuthenticator?: () => boolean }
  if (browserApp.enableWebAuthnBrowserAuthenticator?.()) return 'off'

  // Chromium checks the executable's keychain group and Secure Enclave before offering Touch ID.
  if (existsSync(join(process.resourcesPath, '..', 'embedded.provisionprofile'))) {
    app.configureWebAuthn({ touchID: { keychainAccessGroup: MAC_KEYCHAIN_ACCESS_GROUP } })
  }
  browser.registerPreloadScript({ type: 'frame', filePath: preload })

  ipcMain.on(channel, ({ senderFrame }) => {
    if (senderFrame) prompts.get(senderFrame)?.abort()
  })
  ipcMain.handle(channel, ({ sender, senderFrame: frame }) => {
    if (!frame || prompts.has(frame)) return false
    return prompt(sender, frame)
  })

  const session = browser as HybridSession
  if (!session.enableWebAuthnHybrid) return 'fallback'
  session.on('webauthn-hybrid-end', (_event, frame) => prompts.get(frame)?.abort())
  session.on('webauthn-hybrid', async (_event, frame, rpId, qr, usb, cancel) => {
    const sender = webContents.fromFrame(frame)
    if (!sender) return
    if (await prompt(sender, frame, { rpId, qr, usb })) cancel()
  })
  session.enableWebAuthnHybrid()
  return 'hybrid'

  async function prompt(sender: WebContents, frame: WebFrameMain, hybrid?: HybridPrompt) {
    if (sender.isDestroyed() || sender.session !== browser || frame !== sender.mainFrame) return false
    const owner = ownerOf(sender)
    const host = owner?.hostWebContents
    if (!owner || owner.session !== browser || !host || host.isDestroyed() || !isTrustedRendererURL(host.getURL())) return false
    const page = URL.parse(sender.getURL())
    if (page?.protocol !== 'https:') return false

    if (hybrid?.qr) {
      const dialogPreload = join(dirname(preload), 'passkeyDialog.js')
      const result = await present(sender, frame, (parent, signal) => showPasskeyDialog(parent, signal, dialogPreload, hybrid))
      return result === 'cancel'
    }

    const destination = restartURL(sender, owner, page)
    const key = hybrid?.usb === false ? '' : ' You can also insert and touch a security key now.'
    const response = await ask(sender, frame, {
      message: `Sign in to ${page.host}`,
      detail: `Choose “Try another way” on the site to use a password or another sign-in method.${key}\n\nFor a browser passkey, sign in at ${new URL(destination).host} in Chrome, Edge or Firefox. Then return to Jaz to import cookies from that profile.`,
      buttons: ['Try Another Way', 'Open & Import Cookies'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (response === undefined) return false
    if (response === 1) await openAndImport(sender, owner, destination)
    return true
  }
}

// A federated challenge belongs to the in-app session. Restart at the opener's
// HTTPS origin without forwarding the challenge, authorization code or state.
function restartURL(sender: WebContents, owner: WebContents, page: URL) {
  const opener = URL.parse(owner.getURL())
  if (sender !== owner && opener?.protocol === 'https:') return opener.origin + '/'
  return googlePasskeyDestination(page.href, sender.getTitle()) ?? page.origin + '/'
}

export function openGooglePopupSignIn(sender: WebContents, owner: WebContents) {
  const page = URL.parse(sender.getURL())
  if (page && googlePasskeyDestination(page.href)) void openAndImport(sender, owner, restartURL(sender, owner, page))
}

async function openAndImport(sender: WebContents, owner: WebContents, destination: string) {
  const frame = sender.mainFrame
  const host = owner.hostWebContents
  if (!host || host.isDestroyed() || !isTrustedRendererURL(host.getURL())) return
  try {
    await shell.openExternal(destination)
  } catch {
    if (frame.isDestroyed() || frame.detached || prompts.has(frame)) return
    await ask(sender, frame, {
      message: 'Could not open your browser',
      detail: `Visit ${destination} in Chrome, Edge or Firefox. Then return to Jaz to import cookies.`,
    })
  }
  if (!owner.isDestroyed() && !host.isDestroyed() && isTrustedRendererURL(host.getURL())) {
    host.send(BROWSER_PAGE_CHANNEL, owner.id, { type: 'passkey', destination } satisfies BrowserPageEvent)
  }
}
