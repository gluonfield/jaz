import { app, session, type WebContents, type WebPreferences } from 'electron'
import {
  BROWSER_PASSKEY_FALLBACK_ARGUMENT,
  PREVIEW_PARTITION,
  isPreviewURL,
} from '@shared/preview'
import { BROWSER_PAGE_CHANNEL, type BrowserPageEvent } from '@shared/browserPages'
import { configureBrowserPasskeys } from '@main/browserPasskeys'

export const PREVIEW_WEB_PREFERENCES: WebPreferences = {
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  transparent: false,
}

let browserPasskeyFallback = false
const popupOwners = new WeakMap<WebContents, WebContents>()
const previewURLTargets = new Set<number>()

export function registerPreviewPopupOwner(popup: WebContents, owner: WebContents): void {
  popupOwners.set(popup, owner)
}

export function previewWebviewOwner(contents: WebContents): WebContents | null {
  if (contents.isDestroyed()) return null
  if (contents.getType() === 'webview') return contents
  const owner = popupOwners.get(contents)
  return owner && !owner.isDestroyed() ? owner : null
}

// A renderer showing a conversation opens the app's own preview links there.
export function setPreviewURLTarget(contents: WebContents, active: boolean): void {
  if (active) previewURLTargets.add(contents.id)
  else previewURLTargets.delete(contents.id)
}

// A side browser page, and any popup it opened, opens new tabs in the
// conversation that owns the page, whichever conversation is on screen.
function previewURLDelivery(contents: WebContents): ((url: string) => void) | null {
  const page = previewWebviewOwner(contents)
  const host = page?.hostWebContents
  if (page && host) return (url) => host.send(BROWSER_PAGE_CHANNEL, page.id, { type: 'tab', url } satisfies BrowserPageEvent)
  if (previewURLTargets.has(contents.id)) return (url) => contents.send('jaz:open-preview-url', url)
  return null
}

export function canOpenPreviewURL(contents: WebContents): boolean {
  return previewURLDelivery(contents) !== null
}

export function openPreviewURL(url: string, contents: WebContents): boolean {
  const deliver = previewURLDelivery(contents)
  deliver?.(url)
  return deliver !== null
}

export function previewHostPreferences(preload: string): WebPreferences {
  return {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    webviewTag: true,
    additionalArguments: browserPasskeyFallback ? [BROWSER_PASSKEY_FALLBACK_ARGUMENT] : [],
  }
}

export function attachPreviewWebviews(host: WebContents): void {
  host.on('did-attach-webview', (_event, page) => {
    const id = page.id
    page.once('destroyed', () => {
      if (!host.isDestroyed()) host.send(BROWSER_PAGE_CHANNEL, id, null)
    })
  })
  host.on('will-attach-webview', (event, preferences, params) => {
    if (!isPreviewURL(params.src) || params.partition !== PREVIEW_PARTITION) {
      event.preventDefault()
      return
    }
    delete (preferences as WebPreferences & { preloadURL?: string }).preloadURL
    delete preferences.preload
    preferences.additionalArguments = []
    Object.assign(preferences, PREVIEW_WEB_PREFERENCES)
  })
}

export function configureBrowserSessions(chromePreload: string, passkeyFallbackPreload: string, browserPasswordsPreload: string): void {
  const appProduct = `${app.getName().replaceAll(' ', '')}/${app.getVersion()}`
  app.userAgentFallback = app.userAgentFallback
    .replace(` ${appProduct}`, '')
    .replace(` Electron/${process.versions.electron}`, '')
  const browser = session.fromPartition(PREVIEW_PARTITION)
  browser.registerPreloadScript({ type: 'frame', filePath: chromePreload })
  browser.registerPreloadScript({ type: 'frame', filePath: browserPasswordsPreload })
  const passkeys = configureBrowserPasskeys(browser, passkeyFallbackPreload, previewWebviewOwner)
  browserPasskeyFallback = passkeys === 'fallback'
  if (passkeys === 'hybrid') PREVIEW_WEB_PREFERENCES.additionalArguments = ['--jaz-webauthn-hybrid']
  browser.webRequest.onHeadersReceived({ urls: ['https://linkedin.com/*', 'https://www.linkedin.com/*'] }, (details, callback) => {
    const url = new URL(details.url)
    // LinkedIn's guest homepage can be blocked while its sign-in route remains available.
    if (details.resourceType === 'mainFrame' && details.method === 'GET' && details.statusCode === 403 && url.pathname === '/') {
      callback({
        statusLine: 'HTTP/1.1 302 Found',
        responseHeaders: { ...details.responseHeaders, Location: [new URL('/login', url).href] },
      })
    } else {
      callback({})
    }
  })
}
