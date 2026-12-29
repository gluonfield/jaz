import { contextBridge, ipcRenderer } from 'electron'
import { inspectDroppedFile } from '@preload/inspectDroppedFile'
import { claudeVoice } from '@preload/claudeVoiceAPI'
import { browserPopups } from '@preload/browserPopups'
import { browserPasswords } from '@preload/browserPasswords'
import { browserDownloads } from '@preload/browserDownloads'
import { browserCommand } from '@preload/browserCommand'
import { CLOSE_SHORTCUT_CHANNEL } from '@shared/closeShortcut'
import { BROWSER_NEW_TAB_CHANNEL, BROWSER_PASSKEY_FALLBACK_ARGUMENT, BROWSER_PASSKEY_FALLBACK_CHANNEL } from '@shared/preview'
import { BROWSER_PROFILE_CHANNELS, type BrowserProfileAPI } from '@shared/browserProfile'
import { LOCAL_BACKEND_TRANSPORT_URL } from '@shared/localBackend'
import type { DictationAPI, DictationEvent } from '@shared/dictation'

// Stands in for the native speech process, unavailable until a suite turns it
// on: the renderer then starts and stops a session as in the app, and the
// suite plays the events that process would send.
const dictation = { available: false, id: '', handlers: new Set<Parameters<DictationAPI['onEvent']>[0]>() }

if (process.env.JAZ_BROWSER_SMOKE_SUITE === 'google-passkeys') {
  process.getBuiltinModule('module').createRequire(`${process.env.JAZ_BROWSER_SMOKE_DIR}/preload.js`)('./index.js')
} else contextBridge.exposeInMainWorld('jaz', {
  claudeVoice,
  browserPopups,
  browserPasskeyFallback: process.argv.includes(BROWSER_PASSKEY_FALLBACK_ARGUMENT),
  browserPasswords,
  browserDownloads,
  localBackendTransport: LOCAL_BACKEND_TRANSPORT_URL,
  browserProfiles: {
    list: () => ipcRenderer.invoke(BROWSER_PROFILE_CHANNELS.list),
    import: (id, selection) => ipcRenderer.invoke(BROWSER_PROFILE_CHANNELS.import, id, selection),
  } satisfies BrowserProfileAPI,
  windowKind: 'main',
  dictation: {
    availability: async () => dictation.available ? { available: true } : { available: false, reason: 'No suite is dictating.' },
    start: async (id) => {
      dictation.id = id
    },
    stop: async () => {},
    cancel: async () => {},
    onEvent: (handler) => {
      dictation.handlers.add(handler)
      return () => dictation.handlers.delete(handler)
    },
  } satisfies DictationAPI,
  inspectDroppedFile,
  openExternalURL: (url: string) => ipcRenderer.send('jaz:open-external-url', url),
  onOpenPreviewURL: (handler: (url: string) => void) => {
    const listener = (_event: unknown, url: string) => handler(url)
    ipcRenderer.on('jaz:open-preview-url', listener)
    ipcRenderer.send('jaz:set-preview-url-target-active', true)
    return () => {
      ipcRenderer.removeListener('jaz:open-preview-url', listener)
      ipcRenderer.send('jaz:set-preview-url-target-active', false)
    }
  },
  onCloseShortcut: (handler: () => boolean) => {
    const listener = () => {
      if (!handler()) ipcRenderer.send(CLOSE_SHORTCUT_CHANNEL)
    }
    ipcRenderer.on(CLOSE_SHORTCUT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(CLOSE_SHORTCUT_CHANNEL, listener)
  },
  onBrowserPasskeyFallback: (handler: (webContentsId: number, destination: string) => void) => {
    const listener = (_event: unknown, webContentsId: unknown, destination: unknown) => {
      if (typeof webContentsId === 'number' && typeof destination === 'string') handler(webContentsId, destination)
    }
    ipcRenderer.on(BROWSER_PASSKEY_FALLBACK_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_PASSKEY_FALLBACK_CHANNEL, listener)
  },
  onBrowserNewTab: (webContentsId: number, handler: (url: string) => void) => {
    const listener = (_event: unknown, id: unknown, url: unknown) => {
      if (id === webContentsId && typeof url === 'string') handler(url)
    }
    ipcRenderer.on(BROWSER_NEW_TAB_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_NEW_TAB_CHANNEL, listener)
  },
  get apiBaseUrl() {
    return location.origin
  },
  browserCommand,
})
contextBridge.exposeInMainWorld('smoke', {
  claudeFixture: (delay?: boolean) => ipcRenderer.invoke('smoke:claude-fixture', delay),
  claudeOwner: () => ipcRenderer.invoke('smoke:claude-owner'),
  claudeNavigation: () => ipcRenderer.invoke('smoke:claude-navigation'),
  claudeWindows: () => ipcRenderer.invoke('smoke:claude-windows'),
  backend: () => ipcRenderer.invoke('smoke:backend'),
  browserExists: (id: number) => ipcRenderer.invoke('smoke:browser-exists', id),
  hybrid: process.env.JAZ_BROWSER_SMOKE_HYBRID === '1',
  navigationProbe: (enabled?: boolean) => ipcRenderer.invoke('smoke:navigation-probe', enabled),
  openedURLs: () => ipcRenderer.invoke('smoke:opened-urls'),
  popupBounds: (id: number) => ipcRenderer.invoke('smoke:popup-bounds', id),
  popupURLs: () => ipcRenderer.invoke('smoke:popup-urls'),
  tabURLs: () => ipcRenderer.invoke('smoke:tab-urls'),
  passwordStore: () => ipcRenderer.invoke('smoke:password-store'),
  pointer: (type: string, x: number, y: number, button?: 'left' | 'right') => ipcRenderer.invoke('smoke:pointer', type, x, y, button),
  key: (key: string, modifiers?: string[], contentsId?: number) => ipcRenderer.invoke('smoke:key', key, modifiers, contentsId),
  wheel: (x: number, y: number, deltaY: number, control?: boolean) => ipcRenderer.invoke('smoke:wheel', x, y, deltaY, control),
  paint: (name: string, rect?: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke('smoke:paint', name, rect),
  capture: (name?: string) => ipcRenderer.invoke('smoke:capture', name),
  fileDownload: () => ipcRenderer.invoke('smoke:file-download'),
  reducedMotion: (reduce: boolean) => ipcRenderer.invoke('smoke:reduced-motion', reduce),
  resize: (width: number, height: number) => ipcRenderer.invoke('smoke:resize', width, height),
  dropFolder: (x: number, y: number) => ipcRenderer.invoke('smoke:drop-folder', x, y),
  dictationAvailable: (available: boolean) => {
    dictation.available = available
  },
  dictation: (event: DictationEvent) => dictation.handlers.forEach((handler) => handler(dictation.id, event)),
  result: (result: unknown) => ipcRenderer.send('smoke:result', result),
})
