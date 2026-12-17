import type { BrowserNavigationDirection } from '../../../shared/browserNavigation'
import type { NotchAccess, NotificationConfig } from '../../../shared/notifications'
import type { UpdateStatus } from '../../../shared/update'
import type { VoiceOverlayAPI } from '@shared/voice'
import type { AssistantAPI } from '@shared/assistant'
import type { OpenRouteState, WindowKind } from '@shared/windowKind'
import type { ConnectionSessionAPI } from '@shared/connectionSession'
import type { DesktopAppsAPI } from '@shared/desktopApps'
import { normalizeCloudUrl, parseBoolFlag } from '@shared/cloudConfig'
import { LOCAL_BACKEND_URL } from '@shared/localBackend'

export { LOCAL_BACKEND_URL as DEFAULT_API_BASE_URL } from '@shared/localBackend'

export type ClientRuntimeKind = 'electron' | 'web'
export type ClientPlatform = 'desktop' | 'browser'

export interface ClientRuntime {
  connectionSession?: ConnectionSessionAPI
  desktopApps?: DesktopAppsAPI
  voiceOverlay?: VoiceOverlayAPI
  assistant?: AssistantAPI
  kind: ClientRuntimeKind
  platform: ClientPlatform
  deviceKind: ClientPlatform
  windowKind: WindowKind
  cloudUrl: string
  capabilities: {
    localBackend: boolean
    previewWebview: boolean
  }
  encryptCredential?: (value: string) => string
  decryptCredential?: (value: string, allowLegacy?: boolean) => string
  defaultApiBaseUrl: () => string
  localBackendTransport?: string
  setNativeTheme?: (source: 'light' | 'dark' | 'system') => void
  setWindowButtonsVisible?: (visible: boolean) => void
  startLocalBackend?: () => Promise<{ ok: boolean; url?: string; key?: string; error?: string }>
  beginOidcSignIn?: () => Promise<{ redirectUri?: string } | void>
  onOidcCallback?: (handler: (url: string) => void) => () => void
  pickDirectory?: () => Promise<string | null>
  configureNotifications?: (config: NotificationConfig) => Promise<boolean>
  notchAccess?: () => Promise<NotchAccess>
  shareFocusStatus?: () => Promise<NotchAccess>
  getUpdateStatus?: () => Promise<UpdateStatus>
  installUpdate?: () => Promise<{ ok: boolean; error?: string }>
  onUpdateStatus?: (handler: (status: UpdateStatus) => void) => () => void
  openBoardWindow?: (boardId: string) => void
  openExternalURL?: (url: string) => void
  captureScreenRect?: (rect: { x: number; y: number; width: number; height: number }) => Promise<{ ok: boolean; data?: string; denied?: boolean }>
  hideLauncher?: () => void
  placeLauncherGlass?: (rect: { x: number; y: number; width: number; height: number } | null) => void
  onLauncherShown?: (handler: () => void) => () => void
  openInMain?: (path: string, state?: OpenRouteState) => void
  onOpenRoute?: (handler: (path: string, state?: OpenRouteState) => void) => () => void
  onOpenPreviewURL?: (handler: (url: string) => void) => () => void
  onBrowserNavigation?: (handler: (direction: BrowserNavigationDirection) => void) => () => void
  // The handler answers whether it used the shortcut; when it did not, the window closes.
  onCloseShortcut?: (handler: () => boolean) => () => void
  onPreviewFindShortcut?: (handler: () => void) => () => void
}

function isHostedCloudWebBuild(): boolean {
  return parseBoolFlag(import.meta.env.VITE_JAZ_LOCAL_ENABLED, true) === false
}

function webOriginCloudUrl(): string {
  const origin = normalizeCloudUrl(typeof window !== 'undefined' ? window.location?.origin : undefined)
  return origin && origin !== LOCAL_BACKEND_URL ? origin : ''
}

function webCloudUrl(): string {
  const configured = normalizeCloudUrl(import.meta.env.VITE_JAZ_CLOUD_URL)
  if (configured) {
    return configured
  }
  return isHostedCloudWebBuild() ? webOriginCloudUrl() : ''
}

function webDefaultApiBaseUrl(): string {
  const configured = import.meta.env.VITE_JAZ_API_URL?.trim()
  // "origin" targets the origin the app is served from, so one build works
  // behind a reverse proxy at any domain (app and API share an origin).
  if (configured === 'origin') return typeof window !== 'undefined' ? window.location.origin : ''
  if (configured) return configured
  const cloudUrl = webCloudUrl()
  if (cloudUrl) return cloudUrl
  return LOCAL_BACKEND_URL
}

function createRuntime(): ClientRuntime {
  const electron = typeof window !== 'undefined' ? window.jaz : undefined
  if (electron) {
    const localEnabled = electron.localEnabled ?? true
    return {
      kind: 'electron',
      connectionSession: electron.connectionSession,
      desktopApps: electron.desktopApps,
      platform: 'desktop',
      deviceKind: 'desktop',
      windowKind: electron.windowKind,
      cloudUrl: normalizeCloudUrl(electron.cloudUrl),
      capabilities: {
        localBackend: localEnabled,
        previewWebview: true,
      },
      defaultApiBaseUrl: () => electron.apiBaseUrl,
      localBackendTransport: electron.localBackendTransport,
      setNativeTheme: electron.setNativeTheme,
      setWindowButtonsVisible: electron.setWindowButtonsVisible,
      startLocalBackend: electron.startLocalBackend,
      beginOidcSignIn: electron.beginOidcSignIn,
      onOidcCallback: electron.onOidcCallback,
      encryptCredential: electron.encryptCredential,
      decryptCredential: electron.decryptCredential,
      pickDirectory: electron.pickDirectory,
      configureNotifications: electron.configureNotifications,
      notchAccess: electron.notchAccess,
      shareFocusStatus: electron.shareFocusStatus,
      getUpdateStatus: electron.getUpdateStatus,
      installUpdate: electron.installUpdate,
      onUpdateStatus: electron.onUpdateStatus,
      openBoardWindow: electron.openBoardWindow,
      openExternalURL: electron.openExternalURL,
      captureScreenRect: electron.captureScreenRect,
      hideLauncher: electron.hideLauncher,
      placeLauncherGlass: electron.placeLauncherGlass,
      onLauncherShown: electron.onLauncherShown,
      openInMain: electron.openInMain,
      onOpenRoute: electron.onOpenRoute,
      onOpenPreviewURL: electron.onOpenPreviewURL,
      onBrowserNavigation: electron.onBrowserNavigation,
      onCloseShortcut: electron.onCloseShortcut,
      onPreviewFindShortcut: electron.onPreviewFindShortcut,
      voiceOverlay: electron.voiceOverlay,
      assistant: electron.assistant,
    }
  }
  return {
    kind: 'web',
    platform: 'browser',
    deviceKind: 'browser',
    windowKind: 'main',
    cloudUrl: webCloudUrl(),
    capabilities: {
      localBackend: false,
      previewWebview: false,
    },
    defaultApiBaseUrl: webDefaultApiBaseUrl,
  }
}

export const clientRuntime = createRuntime()

export function backendTransportUrl(url: string): string {
  const transport = clientRuntime.localBackendTransport
  return transport && url.startsWith(LOCAL_BACKEND_URL + '/')
    ? transport + url.slice(LOCAL_BACKEND_URL.length)
    : url
}

export function backendFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(backendTransportUrl(url), init)
}

// The macOS traffic lights only exist in the desktop app, which hides the
// native titlebar and redraws its own; window-top headers clear them there.
// The browser client (even on a Mac) keeps the OS title bar, so there is
// nothing at the window's top-left to dodge.
export const isMacDesktop =
  clientRuntime.kind === 'electron' && typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

export function openExternal(url: string): void {
  if (clientRuntime.openExternalURL) {
    clientRuntime.openExternalURL(url)
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function popOutBoard(boardId: string): void {
  if (clientRuntime.openBoardWindow) {
    clientRuntime.openBoardWindow(boardId)
    return
  }
  window.open(`/apps/${boardId}`, '_blank', 'noopener,noreferrer')
}
