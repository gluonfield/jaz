import { BrowserWindow } from 'electron'
import { toDataURL } from 'qrcode'
import { passkeyDialogPage } from './passkeyDialogPage'

export type HybridPrompt = { rpId: string; qr: string; usb: boolean }

export async function showPasskeyDialog(
  parent: BrowserWindow,
  signal: AbortSignal,
  preload: string,
  { rpId, qr, usb }: HybridPrompt,
) {
  const image = await toDataURL(qr, { width: 512, margin: 4 })
  if (signal.aborted || parent.isDestroyed()) return
  const sheet = new BrowserWindow({
    parent,
    modal: parent.isVisible(),
    focusable: parent.isVisible(),
    show: false,
    width: 420,
    height: 488,
    frame: false,
    resizable: false,
    fullscreenable: false,
    minimizable: false,
    skipTaskbar: true,
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
  })
  const close = () => sheet.destroy()
  signal.addEventListener('abort', close, { once: true })
  const closed = new Promise<void>(resolve => sheet.once('closed', () => resolve()))
  try {
    sheet.setContentProtection(true)
    sheet.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    sheet.webContents.on('will-navigate', event => event.preventDefault())
    sheet.webContents.once('preload-error', close)
    sheet.webContents.once('render-process-gone', close)
    await sheet.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(passkeyDialogPage))
    if (!sheet.isDestroyed()) {
      sheet.webContents.send('jaz:passkey-dialog', { rpId, image, usb })
      if (parent.isVisible()) sheet.show()
    }
    await closed
  } finally {
    signal.removeEventListener('abort', close)
    if (!sheet.isDestroyed()) close()
  }
}
