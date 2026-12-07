export const PASSWORD_CHANNEL = 'jaz:browser-passwords'
export const PASSWORD_CHANGED_CHANNEL = 'jaz:browser-passwords:changed'

export type BrowserPasswordEntry = {
  origin: string
  username: string
}

export type BrowserPasswordState = {
  origin: string
  usernames: string[]
  entries?: BrowserPasswordEntry[]
  locked: boolean
  pending?: { id: string; origin: string; username: string; update: boolean }
  error?: string
}

export type BrowserPasswordAction =
  | { kind: 'save' | 'dismiss'; id: string }
  | { kind: 'fill' | 'remove'; origin: string; username: string }
  | { kind: 'capture' | 'unlock' }

export type BrowserPasswordAPI = {
  state: (webContentsId: number) => Promise<BrowserPasswordState>
  act: (webContentsId: number, action: BrowserPasswordAction) => Promise<BrowserPasswordState>
  subscribe: (webContentsId: number, handler: () => void) => () => void
}
