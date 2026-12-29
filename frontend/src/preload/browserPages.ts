import { ipcRenderer } from 'electron'
import { BROWSER_PAGE_CHANNEL, popupCommandChannel, type BrowserPageAPI, type BrowserPageEvent } from '@shared/browserPages'

// A page can open a popup or request credentials before dom-ready exposes
// its ID to the renderer. Keep only the latest state for each early popup.
const listeners = new Map<number, (event: BrowserPageEvent) => void>()
const pending = new Map<number, Map<number | string, BrowserPageEvent>>()
ipcRenderer.on(BROWSER_PAGE_CHANNEL, (_event, owner: number, event: BrowserPageEvent | null) => {
  if (!event) {
    listeners.delete(owner)
    pending.delete(owner)
    return
  }
  const listener = listeners.get(owner)
  if (listener) return listener(event)
  const events = pending.get(owner) ?? new Map<number | string, BrowserPageEvent>()
  pending.set(owner, events)
  switch (event.type) {
    case 'tab': return events.set(event.url, event)
    case 'passkey': return events.set(event.type, event)
    case 'popup':
      if (event.popup) events.set(event.id, event)
      else events.delete(event.id)
  }
})

export const browserPages: BrowserPageAPI = {
  subscribe(owner, listener) {
    listeners.set(owner, listener)
    queueMicrotask(() => {
      if (listeners.get(owner) !== listener) return
      const events = pending.get(owner)
      if (!events) return
      pending.delete(owner)
      for (const event of events.values()) listener(event)
    })
    return () => {
      if (listeners.get(owner) === listener) listeners.delete(owner)
    }
  },
  command: (id, command) => ipcRenderer.send(popupCommandChannel(id), command),
}
