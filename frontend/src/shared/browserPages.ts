export const BROWSER_PAGE_CHANNEL = 'jaz:browser-page'
export const popupCommandChannel = (id: number) => `jaz:browser-popup:${id}`

export type BrowserPopup = {
  origin: string
  canGoBack: boolean
  canGoForward: boolean
  googleChallenge: boolean
  openerId?: number
}

export type BrowserPageEvent =
  | { type: 'tab'; url: string }
  | { type: 'passkey'; destination: string }
  | { type: 'popup'; id: number; popup: BrowserPopup | null }

export type PopupBounds = { x: number; y: number; width: number; height: number }
export type PopupCommand = 'close' | 'passkey' | 'reload' | 'back' | 'forward' | 'hide' | PopupBounds

export type BrowserPageAPI = {
  subscribe: (ownerId: number, listener: (event: BrowserPageEvent) => void) => () => void
  command: (id: number, command: PopupCommand) => void
}
