export const BROWSER_POPUP_CHANNEL = 'jaz:browser-popup'

export type BrowserPopup = {
  id: number
  origin: string
  googleChallenge: boolean
  canGoBack: boolean
  canGoForward: boolean
}

export type PopupCommand = 'close' | 'passkey' | 'reload' | 'back' | 'forward' | null | {
  x: number
  y: number
  width: number
  height: number
}

export type BrowserPopupAPI = {
  subscribe: (ownerId: number, listener: (id: number, popup: BrowserPopup | null) => void) => () => void
  command: (id: number, command: PopupCommand) => void
}
