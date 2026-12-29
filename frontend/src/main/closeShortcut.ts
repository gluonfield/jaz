import type { BrowserWindow, WebContents } from 'electron'
import { CLOSE_SHORTCUT_CHANNEL } from '@shared/closeShortcut'

// Command-W pressed anywhere in the window, in its page, a frame or one of its
// browser tabs, goes to the page before that frame or the menu can act on it.
// The page closes what it shows on top, or sends the shortcut back when it has
// nothing to close, and the window closes.
export function attachCloseShortcut(window: BrowserWindow): void {
  const page = window.webContents
  forwardCloseShortcut(page, page)
  page.on('did-attach-webview', (_event, tab) => forwardCloseShortcut(tab, page))
  page.ipc.on(CLOSE_SHORTCUT_CHANNEL, () => window.close())
}

export function forwardCloseShortcut(contents: WebContents, page: WebContents): void {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.meta || input.control || input.alt || input.shift || input.isAutoRepeat || input.key.toLowerCase() !== 'w') return
    event.preventDefault()
    page.send(CLOSE_SHORTCUT_CHANNEL)
  })
}
