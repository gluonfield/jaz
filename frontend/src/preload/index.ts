import { claudeVoice } from '@preload/claudeVoiceAPI'
import { CLAUDE_VOICE_ARGUMENT } from '@shared/claudeVoice'
import { installClaudeVoice } from '@preload/claudeVoice'
import { contextBridge, ipcRenderer } from 'electron'
import { inspectDroppedFile } from '@preload/inspectDroppedFile'
import { COMPUTER_CHANNEL, type ComputerAPI } from '@shared/computerControl'
import {
  PERMISSION_GUIDE_CHANNEL,
  SYSTEM_PERMISSIONS_CHANNEL,
  type PermissionGuideAPI,
  type SystemPermissionsAPI,
} from '@shared/systemPermissions'
import { SECONDARY_WINDOW_KINDS, type OpenRouteState } from '@shared/windowKind'
import { browserPopups } from '@preload/browserPopups'
import { browserPasswords } from '@preload/browserPasswords'
import { browserDownloads } from '@preload/browserDownloads'
import {
  BROWSER_NEW_TAB_CHANNEL,
  BROWSER_PASSKEY_FALLBACK_ARGUMENT,
  BROWSER_PASSKEY_FALLBACK_CHANNEL,
} from '@shared/preview'
import { browserCommand } from '@preload/browserCommand'
import { BROWSER_PROFILE_CHANNELS, type BrowserProfileAPI } from '@shared/browserProfile'
import {
  BROWSER_NAVIGATION_CHANNEL,
  type BrowserNavigationDirection,
} from '../shared/browserNavigation'
import { PREVIEW_FIND_SHORTCUT_CHANNEL } from '../shared/previewFind'
import { CLOSE_SHORTCUT_CHANNEL } from '@shared/closeShortcut'
import { ISLAND_CHANNEL, type IslandAPI, type NotchAccess, type NotificationConfig } from '../shared/notifications'
import type { UpdateStatus } from '../shared/update'
import type { DictationAPI, DictationEvent } from '../shared/dictation'
import type { VoiceCommand, VoiceOverlayAPI, VoiceOverlayState } from '@shared/voice'
import { CONNECTION_SESSION_CHANNEL, LOCAL_SESSION_CHANNEL, type ConnectionSessionAPI, type SessionDocument, type SessionSnapshot } from '@shared/connectionSession'
import { readNodeCloudConfig } from '@shared/cloudConfig'
import { LOCAL_BACKEND_TRANSPORT_URL, LOCAL_BACKEND_URL } from '@shared/localBackend'
import { FILE_ACTIONS_CHANNEL, type FileActionsAPI } from '@shared/fileActions'
import { DESKTOP_APPS_CHANNEL, type DesktopAppsAPI } from '@shared/desktopApps'
import {
  ASSISTANT_CHANNEL,
  type AssistantAPI,
  type AssistantAction,
  type QuickDictateCommand,
  type QuickDictateState,
} from '@shared/assistant'

const cloudConfig = readNodeCloudConfig(process.env)
const apiBaseUrl = process.env['JAZ_API_URL'] ?? (cloudConfig.localEnabled ? LOCAL_BACKEND_URL : cloudConfig.cloudUrl || LOCAL_BACKEND_URL)

const windowKind = SECONDARY_WINDOW_KINDS.find((kind) => process.argv.includes(`--jaz-${kind}-window`)) ?? 'main'
let previewURLTargetSubscriptions = 0
const browserNewTabs = new Map<number, (url: string) => void>()
ipcRenderer.on(BROWSER_NEW_TAB_CHANNEL, (_event, webContentsId: unknown, url: unknown) => {
  if (typeof webContentsId === 'number' && typeof url === 'string') browserNewTabs.get(webContentsId)?.(url)
})
let sessionDocument: number | undefined

function sessionRequest<T>(request: unknown): T {
  const result = ipcRenderer.sendSync(CONNECTION_SESSION_CHANNEL, request) as { value: T; error?: string }
  if (result.error) {
    throw new Error(result.error)
  }
  return result.value
}

const connectionSession: ConnectionSessionAPI = {
  read: () => {
    const result = sessionRequest<SessionDocument | null>({ operation: 'read' })
    sessionDocument = result?.document
    return result
  },
  update: (request) => sessionRequest<SessionSnapshot>(request),
  local: (document, revision) => ipcRenderer.invoke(LOCAL_SESSION_CHANNEL, document, revision),
  subscribe: (handler) => {
    const listener = (_event: unknown, value: { document: number; snapshot: SessionSnapshot }) => {
      if (value.document === sessionDocument) {
        handler(value.snapshot)
      }
    }
    ipcRenderer.on(CONNECTION_SESSION_CHANNEL, listener)
    return () => ipcRenderer.removeListener(CONNECTION_SESSION_CHANNEL, listener)
  },
}

if (process.argv.includes(CLAUDE_VOICE_ARGUMENT)) {
  installClaudeVoice()
} else {
  contextBridge.exposeInMainWorld('jaz', {
    claudeVoice,
    connectionSession,
    browserPopups,
    browserPasswords,
    browserDownloads,
    browserPasskeyFallback: process.argv.includes(BROWSER_PASSKEY_FALLBACK_ARGUMENT),
    fileActions: {
      canReveal: (backendUrl, sessionId) => ipcRenderer.invoke(FILE_ACTIONS_CHANNEL, 'canReveal', backendUrl, sessionId),
      reveal: (backendUrl, sessionId, path) => ipcRenderer.invoke(FILE_ACTIONS_CHANNEL, 'reveal', backendUrl, sessionId, path),
    } satisfies FileActionsAPI,
    desktopApps: {
      list: () => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}list`),
      get: (appId) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}get`, appId),
      install: (input) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}install`, input),
      uninstall: (appId) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}uninstall`, appId),
      open: (appId) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}open`, appId),
      reveal: (appId) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}reveal`, appId),
      setPermissions: (appId, bundleSha256, permissions, scopedFolders, allowDesktopFullAccess) =>
        ipcRenderer.invoke(
          `${DESKTOP_APPS_CHANNEL}setPermissions`,
          appId,
          bundleSha256,
          permissions,
          scopedFolders,
          allowDesktopFullAccess,
        ),
      syncBundle: (appId, bundleSha256, declaredCapabilities) =>
        ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}syncBundle`, appId, bundleSha256, declaredCapabilities),
      setAlwaysOnTop: (appId, enabled) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}setAlwaysOnTop`, appId, enabled),
      showNotification: (appId, title, body) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}showNotification`, appId, title, body),
      registerShortcut: (appId, accelerator) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}registerShortcut`, appId, accelerator),
      setTray: (appId, enabled, title) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}setTray`, appId, enabled, title),
      pickScopedFolder: (appId) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}pickScopedFolder`, appId),
      fsList: (appId, folderPath, relPath) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}fsList`, appId, folderPath, relPath),
      fsRead: (appId, folderPath, relPath) => ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}fsRead`, appId, folderPath, relPath),
      fsWrite: (appId, folderPath, relPath, content) =>
        ipcRenderer.invoke(`${DESKTOP_APPS_CHANNEL}fsWrite`, appId, folderPath, relPath, content),
    } satisfies DesktopAppsAPI,
    computer: {
      status: () => ipcRenderer.invoke(COMPUTER_CHANNEL + 'status'),
      begin: (id, session) => ipcRenderer.invoke(COMPUTER_CHANNEL + 'begin', id, session),
      call: (id, action) => ipcRenderer.invoke(COMPUTER_CHANNEL + 'call', id, action),
      end: (id) => ipcRenderer.invoke(COMPUTER_CHANNEL + 'end', id),
      cancel: (id) => ipcRenderer.invoke(COMPUTER_CHANNEL + 'cancel', id),
    } satisfies ComputerAPI,
    systemPermissions: {
      status: () => ipcRenderer.invoke(SYSTEM_PERMISSIONS_CHANNEL + 'status'),
      allow: (permission) => ipcRenderer.invoke(SYSTEM_PERMISSIONS_CHANNEL + 'allow', permission),
    } satisfies SystemPermissionsAPI,
    permissionGuide: {
      drag: () => ipcRenderer.send(PERMISSION_GUIDE_CHANNEL + 'drag'),
      close: () => ipcRenderer.send(PERMISSION_GUIDE_CHANNEL + 'close'),
    } satisfies PermissionGuideAPI,
    voiceOverlay: {
      drag: (point) => ipcRenderer.send('jaz:voice:drag', point),
      resize: (height) => ipcRenderer.send('jaz:voice:resize', height),
      publish: (state) => ipcRenderer.send('jaz:voice:publish', state),
      subscribe: (handler) => {
        const listener = (_event: unknown, state: VoiceOverlayState | null) => handler(state)
        ipcRenderer.on('jaz:voice:state', listener)
        ipcRenderer.send('jaz:voice:ready')
        return () => ipcRenderer.removeListener('jaz:voice:state', listener)
      },
      command: (command) => ipcRenderer.send('jaz:voice:command', command),
      onCommand: (handler) => {
        const listener = (_event: unknown, command: VoiceCommand) => handler(command)
        ipcRenderer.on('jaz:voice:command', listener)
        return () => ipcRenderer.removeListener('jaz:voice:command', listener)
      },
    } satisfies VoiceOverlayAPI,
    island: {
      onState: (listener) => {
        const handler = (_event: unknown, state: Parameters<typeof listener>[0]) => listener(state)
        ipcRenderer.on(`${ISLAND_CHANNEL}state`, handler)
        ipcRenderer.send(`${ISLAND_CHANNEL}ready`)
        return () => ipcRenderer.removeListener(`${ISLAND_CHANNEL}state`, handler)
      },
      command: (command) => ipcRenderer.send(`${ISLAND_CHANNEL}command`, command),
    } satisfies IslandAPI,
    assistant: {
      onTrigger: (handler) => {
        const listener = (_event: unknown, action: AssistantAction) => handler(action)
        ipcRenderer.on(`${ASSISTANT_CHANNEL}trigger`, listener)
        ipcRenderer.send(`${ASSISTANT_CHANNEL}ready`)
        return () => ipcRenderer.removeListener(`${ASSISTANT_CHANNEL}trigger`, listener)
      },
      trigger: (action) => ipcRenderer.send(`${ASSISTANT_CHANNEL}trigger`, action),
      focusMain: () => ipcRenderer.send(`${ASSISTANT_CHANNEL}focus-main`),
      publishQuickDictate: (state) => ipcRenderer.send(`${ASSISTANT_CHANNEL}publish`, state),
      onQuickDictateCommand: (handler) => {
        const listener = (_event: unknown, command: QuickDictateCommand) => handler(command)
        ipcRenderer.on(`${ASSISTANT_CHANNEL}pill-command`, listener)
        return () => ipcRenderer.removeListener(`${ASSISTANT_CHANNEL}pill-command`, listener)
      },
      subscribeQuickDictate: (handler) => {
        const listener = (_event: unknown, state: QuickDictateState | null) => handler(state)
        ipcRenderer.on(`${ASSISTANT_CHANNEL}pill-state`, listener)
        ipcRenderer.send(`${ASSISTANT_CHANNEL}pill-ready`)
        return () => ipcRenderer.removeListener(`${ASSISTANT_CHANNEL}pill-state`, listener)
      },
      sendQuickDictateCommand: (command) => ipcRenderer.send(`${ASSISTANT_CHANNEL}pill-command`, command),
    } satisfies AssistantAPI,
    dictation: {
      availability: () => ipcRenderer.invoke('jaz:dictation:availability'),
      start: (id) => ipcRenderer.invoke('jaz:dictation:start', id),
      stop: (id) => ipcRenderer.invoke('jaz:dictation:stop', id),
      cancel: (id) => ipcRenderer.invoke('jaz:dictation:cancel', id),
      onEvent: (handler) => {
        const listener = (_event: unknown, id: string, event: DictationEvent) => handler(id, event)
        ipcRenderer.on('jaz:dictation:event', listener)
        return () => ipcRenderer.removeListener('jaz:dictation:event', listener)
      },
    } satisfies DictationAPI,
    browserProfiles: {
      list: () => ipcRenderer.invoke(BROWSER_PROFILE_CHANNELS.list),
      import: (profileId, selection) => ipcRenderer.invoke(BROWSER_PROFILE_CHANNELS.import, profileId, selection),
    } satisfies BrowserProfileAPI,
    browserCommand,
    encryptCredential: (value: string): string => {
      const result = ipcRenderer.sendSync('jaz:credential-encryption', 'encrypt', value) as { value?: string; error?: string }
      if (result.error || !result.value) {
        throw new Error(result.error || 'Credential encryption failed')
      }
      return result.value
    },
    decryptCredential: (value: string, allowLegacy?: boolean): string => {
      const result = ipcRenderer.sendSync('jaz:credential-encryption', 'decrypt', value, allowLegacy === true) as { value?: string; error?: string }
      if (result.error || result.value === undefined) {
        throw new Error(result.error || 'Credential decryption failed')
      }
      return result.value
    },
    apiBaseUrl,
    cloudUrl: cloudConfig.cloudUrl,
    localEnabled: cloudConfig.localEnabled,
    localBackendTransport: LOCAL_BACKEND_TRANSPORT_URL,
    windowKind,
    inspectDroppedFile,
    setNativeTheme: (source: 'light' | 'dark' | 'system') =>
      ipcRenderer.send('jaz:set-native-theme', source),
    setWindowButtonsVisible: (visible: boolean) => ipcRenderer.send('jaz:set-window-buttons-visible', visible),
    startLocalBackend: (): Promise<{ ok: boolean; url?: string; key?: string; error?: string }> =>
      ipcRenderer.invoke('jaz:start-local-backend'),
    beginOidcSignIn: (): Promise<{ redirectUri?: string } | void> => ipcRenderer.invoke('jaz:oidc-begin'),
    onOidcCallback: (handler: (url: string) => void): (() => void) => {
      const listener = (_event: unknown, url: unknown): void => {
        if (typeof url === 'string') handler(url)
      }
      ipcRenderer.on('jaz:oidc-callback', listener)
      return () => ipcRenderer.removeListener('jaz:oidc-callback', listener)
    },
    pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('jaz:pick-directory'),
    configureNotifications: (config: NotificationConfig): Promise<boolean> =>
      ipcRenderer.invoke('jaz:configure-notifications', config),
    notchAccess: (): Promise<NotchAccess> => ipcRenderer.invoke('jaz:notifications:notch-access'),
    shareFocusStatus: (): Promise<NotchAccess> => ipcRenderer.invoke('jaz:notifications:share-focus'),
    getUpdateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke('jaz:get-update-status'),
    installUpdate: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('jaz:install-update'),
    onUpdateStatus: (handler: (status: UpdateStatus) => void): (() => void) => {
      const listener = (_event: unknown, status: unknown): void => {
        if (
          typeof status === 'object' &&
          status !== null &&
          'state' in status &&
          typeof status.state === 'string'
        ) {
          handler(status as UpdateStatus)
        }
      }
      ipcRenderer.on('jaz:update-status', listener)
      return () => ipcRenderer.removeListener('jaz:update-status', listener)
    },
    openBoardWindow: (boardId: string) => ipcRenderer.send('jaz:open-board-window', boardId),
    openExternalURL: (url: string) => ipcRenderer.send('jaz:open-external-url', url),
    captureScreenRect: (rect: {
      x: number
      y: number
      width: number
      height: number
    }): Promise<{ ok: boolean; data?: string; denied?: boolean }> =>
      ipcRenderer.invoke('jaz:capture-screen-rect', rect),
    hideLauncher: () => ipcRenderer.send('jaz:hide-launcher'),
    placeLauncherGlass: (rect: { x: number; y: number; width: number; height: number } | null) => ipcRenderer.send('jaz:launcher-glass', rect),
    onLauncherShown: (handler: () => void): (() => void) => {
      const listener = (): void => handler()
      ipcRenderer.on('jaz:launcher-shown', listener)
      return () => ipcRenderer.removeListener('jaz:launcher-shown', listener)
    },
    // Board windows deep-link into the main app instead of navigating themselves.
    openInMain: (path: string, state?: OpenRouteState) => ipcRenderer.send('jaz:open-in-main', path, state),
    onOpenRoute: (handler: (path: string, state?: OpenRouteState) => void): (() => void) => {
      const listener = (_event: unknown, path: unknown, state?: OpenRouteState): void => {
        if (typeof path === 'string') handler(path, state)
      }
      ipcRenderer.on('jaz:open-route', listener)
      return () => ipcRenderer.removeListener('jaz:open-route', listener)
    },
    onOpenPreviewURL: (handler: (url: string) => void): (() => void) => {
      const listener = (_event: unknown, url: unknown): void => {
        if (typeof url === 'string') handler(url)
      }
      ipcRenderer.on('jaz:open-preview-url', listener)
      previewURLTargetSubscriptions += 1
      if (previewURLTargetSubscriptions === 1) {
        ipcRenderer.send('jaz:set-preview-url-target-active', true)
      }
      return () => {
        ipcRenderer.removeListener('jaz:open-preview-url', listener)
        previewURLTargetSubscriptions = Math.max(0, previewURLTargetSubscriptions - 1)
        if (previewURLTargetSubscriptions === 0) {
          ipcRenderer.send('jaz:set-preview-url-target-active', false)
        }
      }
    },
    onBrowserNavigation: (handler: (direction: BrowserNavigationDirection) => void): (() => void) => {
      const listener = (_event: unknown, direction: unknown): void => {
        if (direction === 'back' || direction === 'forward') handler(direction)
      }
      ipcRenderer.on(BROWSER_NAVIGATION_CHANNEL, listener)
      return () => ipcRenderer.removeListener(BROWSER_NAVIGATION_CHANNEL, listener)
    },
    onCloseShortcut: (handler: () => boolean): (() => void) => {
      const listener = (): void => {
        if (!handler()) ipcRenderer.send(CLOSE_SHORTCUT_CHANNEL)
      }
      ipcRenderer.on(CLOSE_SHORTCUT_CHANNEL, listener)
      return () => ipcRenderer.removeListener(CLOSE_SHORTCUT_CHANNEL, listener)
    },
    onPreviewFindShortcut: (handler: () => void): (() => void) => {
      const listener = (): void => handler()
      ipcRenderer.on(PREVIEW_FIND_SHORTCUT_CHANNEL, listener)
      return () => ipcRenderer.removeListener(PREVIEW_FIND_SHORTCUT_CHANNEL, listener)
    },
    onBrowserPasskeyFallback: (handler: (webContentsId: number, destination: string) => void): (() => void) => {
      const listener = (_event: unknown, webContentsId: unknown, destination: unknown): void => {
        if (typeof webContentsId === 'number' && typeof destination === 'string') {
          handler(webContentsId, destination)
        }
      }
      ipcRenderer.on(BROWSER_PASSKEY_FALLBACK_CHANNEL, listener)
      return () => ipcRenderer.removeListener(BROWSER_PASSKEY_FALLBACK_CHANNEL, listener)
    },
    onBrowserNewTab: (webContentsId: number, handler: (url: string) => void): (() => void) => {
      browserNewTabs.set(webContentsId, handler)
      return () => {
        if (browserNewTabs.get(webContentsId) === handler) browserNewTabs.delete(webContentsId)
      }
    },
  })
}
