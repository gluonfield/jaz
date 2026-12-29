import { BrowserWindow, session, shell, WebContentsView, type Event, type WebContents } from 'electron'
import { openGooglePopupSignIn } from '@main/browserPasskeys'
import { forwardCloseShortcut } from '@main/closeShortcut'
import { isTrustedRendererURL, trustedWindowListener } from '@main/permissions'
import { PREVIEW_WEB_PREFERENCES, previewWebviewOwner, registerPreviewPopupOpener } from '@main/previewSession'
import { BROWSER_POPUP_CHANNEL as channel, type PopupCommand } from '@shared/browserPopup'
import { PREVIEW_PARTITION, googlePasskeyDestination, isPreviewURL } from '@shared/preview'

function canNavigate(url: string): boolean {
  return url === 'about:blank' || isPreviewURL(url)
}

export function attachWindowOpenHandler(
  contents: WebContents,
  openExternal = shell.openExternal,
  openTab?: (url: string) => boolean,
): void {
  if (contents.session !== session.fromPartition(PREVIEW_PARTITION)) {
    contents.setWindowOpenHandler(({ url }) => {
      if (!isPreviewURL(url) || !openTab?.(url)) {
        void openExternal(url)
      }
      return { action: 'deny' }
    })
    return
  }
  const guard = (event: Event, url: string) => {
    if (!canNavigate(url)) event.preventDefault()
  }
  contents.on('will-navigate', guard)
  contents.on('will-redirect', guard)
  contents.setWindowOpenHandler(({ url, disposition, postBody }) => {
    const owner = previewWebviewOwner(contents)
    const host = owner?.hostWebContents
    if (!canNavigate(url) || !owner || !host || !isTrustedRendererURL(host.getURL())) return { action: 'deny' }
    const window = BrowserWindow.fromWebContents(host)
    if (!window) return { action: 'deny' }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: { ...PREVIEW_WEB_PREFERENCES, preload: undefined },
      },
      createWindow(options) {
        // Only Chromium's actual child distinguishes a plain window.open() from
        // a target=_blank link. Both can have an empty feature list and disposition "foreground-tab".
        const view = new WebContentsView(options)
        const child = view.webContents
        const tab = disposition === 'foreground-tab' || disposition === 'background-tab'
        if (tab && !postBody && !child.opener && isPreviewURL(url) && openTab?.(url)) {
          child.once('will-navigate', event => event.preventDefault())
          queueMicrotask(() => {
            if (!child.isDestroyed()) child.close()
          })
          return child
        }
        registerPreviewPopupOpener(child, contents)
        attachPopup(window, owner, contents, view)
        return child
      },
    }
  })
}

function attachPopup(window: BrowserWindow, owner: WebContents, opener: WebContents, view: WebContentsView) {
  const host = window.webContents
  const child = view.webContents
  const id = child.id
  const ownerId = owner.id
  view.setVisible(false)
  window.contentView.addChildView(view)
  forwardCloseShortcut(child, host)

  const close = () => {
    if (!child.isDestroyed()) child.close()
  }
  const control = trustedWindowListener((_event, target: number, command: PopupCommand) => {
    if (target !== id || child.isDestroyed() || owner.isDestroyed()) return
    switch (command) {
      case 'close': return close()
      case 'passkey': return openGooglePopupSignIn(child, owner)
      case 'back': return child.navigationHistory.goBack()
      case 'forward': return child.navigationHistory.goForward()
      case 'reload': return child.reload()
      case null: return view.setVisible(false)
    }
    const { x, y, width, height } = command
    const zoom = host.getZoomFactor()
    const px = (n: number) => Math.round(n * zoom)
    const [w, h] = window.getContentSize()
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
      px(x + width) > w || px(y + height) > h) return view.setVisible(false)
    view.setBounds({ x: px(x), y: px(y), width: px(x + width) - px(x), height: px(y + height) - px(y) })
    if (!view.getVisible()) {
      view.setVisible(true)
      if (window.isFocused()) child.focus()
    }
  })
  host.ipc.on(channel, control)
  const update = () => {
    if (host.isDestroyed() || !isTrustedRendererURL(host.getURL())) return close()
    const url = child.getURL()
    host.send(channel, ownerId, id, {
      id,
      origin: isPreviewURL(url) ? new URL(url).origin : 'about:blank',
      googleChallenge: Boolean(googlePasskeyDestination(url)),
      canGoBack: child.navigationHistory.canGoBack(),
      canGoForward: child.navigationHistory.canGoForward(),
    })
  }
  child.on('did-navigate', update)
  child.on('did-navigate-in-page', update)
  opener.once('destroyed', close)
  child.once('render-process-gone', close)
  child.once('destroyed', () => {
    opener.removeListener('destroyed', close)
    if (host.isDestroyed()) return
    host.ipc.removeListener(channel, control)
    if (isTrustedRendererURL(host.getURL())) host.send(channel, ownerId, id, null)
  })
  update()
}
