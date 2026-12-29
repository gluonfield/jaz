import { ipcRenderer } from 'electron'
import { BROWSER_POPUP_CHANNEL as channel, type BrowserPopup, type BrowserPopupAPI } from '@shared/browserPopup'

// A child can open before the owner webview reports its ID at DOM ready.
const children = new Map<number, { owner: number; popup: BrowserPopup }>()
const listeners = new Map<number, Parameters<BrowserPopupAPI['subscribe']>[1]>()
ipcRenderer.on(channel, (_event, owner: number, id: number, popup: BrowserPopup | null) => {
  if (popup) children.set(id, { owner, popup })
  else children.delete(id)
  listeners.get(owner)?.(id, popup)
})

export const browserPopups: BrowserPopupAPI = {
  subscribe(owner, listener) {
    listeners.set(owner, listener)
    for (const { owner: id, popup } of children.values()) {
      if (owner === id) listener(popup.id, popup)
    }
    return () => listeners.delete(owner)
  },
  command: (id, command) => ipcRenderer.send(channel, id, command),
}
