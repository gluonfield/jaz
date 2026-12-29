import type { ClaudeVoiceAPI } from '@shared/claudeVoice'

export {}

import type { ComputerAPI } from '@shared/computerControl'
import type { PermissionGuideAPI, SystemPermissionsAPI } from '@shared/systemPermissions'
import type { OpenRouteState, WindowKind } from '@shared/windowKind'

import type { BrowserNavigationDirection } from '../shared/browserNavigation'
import type { IslandAPI, NotchAccess, NotificationConfig } from '../shared/notifications'
import type { UpdateStatus } from '../shared/update'
import type { DictationAPI } from '../shared/dictation'
import type { BrowserCommandRequest } from '@shared/browserControl'
import type { BrowserPopupAPI } from '@shared/browserPopup'
import type { BrowserProfileAPI } from '@shared/browserProfile'
import type { BrowserPasswordAPI } from '@shared/browserPasswords'
import type { BrowserDownloadAPI } from '@shared/browserDownloads'
import type { VoiceOverlayAPI } from '@shared/voice'
import type { ConnectionSessionAPI } from '@shared/connectionSession'
import type { FileActionsAPI, InspectDroppedFile } from '@shared/fileActions'
import type { DesktopAppsAPI } from '@shared/desktopApps'
import type { AssistantAPI } from '@shared/assistant'

declare global {
  interface Window {
    jaz?: {
      claudeVoice: ClaudeVoiceAPI
      connectionSession: ConnectionSessionAPI
      fileActions: FileActionsAPI
      desktopApps: DesktopAppsAPI
      computer: ComputerAPI
      systemPermissions: SystemPermissionsAPI
      permissionGuide: PermissionGuideAPI
      voiceOverlay: VoiceOverlayAPI
      island: IslandAPI
      assistant: AssistantAPI
      dictation: DictationAPI
      browserPopups: BrowserPopupAPI
      browserProfiles: BrowserProfileAPI
      browserPasswords: BrowserPasswordAPI
      browserDownloads: BrowserDownloadAPI
      browserPasskeyFallback: boolean
      browserCommand: (request: BrowserCommandRequest) => Promise<unknown>
      encryptCredential: (value: string) => string
      decryptCredential: (value: string, allowLegacy?: boolean) => string
      apiBaseUrl: string
      cloudUrl?: string
      localEnabled?: boolean
      localBackendTransport?: string
      windowKind: WindowKind
      inspectDroppedFile: InspectDroppedFile
      setNativeTheme: (source: 'light' | 'dark' | 'system') => void
      setWindowButtonsVisible: (visible: boolean) => void
      startLocalBackend: () => Promise<{ ok: boolean; url?: string; key?: string; error?: string }>
      beginOidcSignIn?: () => Promise<{ redirectUri?: string } | void>
      onOidcCallback?: (handler: (url: string) => void) => () => void
      pickDirectory?: () => Promise<string | null>
      configureNotifications: (config: NotificationConfig) => Promise<boolean>
      notchAccess: () => Promise<NotchAccess>
      shareFocusStatus: () => Promise<NotchAccess>
      getUpdateStatus: () => Promise<UpdateStatus>
      installUpdate: () => Promise<{ ok: boolean; error?: string }>
      onUpdateStatus: (handler: (status: UpdateStatus) => void) => () => void
      openBoardWindow: (boardId: string) => void
      openExternalURL: (url: string) => void
      captureScreenRect: (rect: {
        x: number
        y: number
        width: number
        height: number
      }) => Promise<{ ok: boolean; data?: string; denied?: boolean }>
      hideLauncher: () => void
      placeLauncherGlass: (rect: { x: number; y: number; width: number; height: number } | null) => void
      onLauncherShown: (handler: () => void) => () => void
      openInMain: (path: string, state?: OpenRouteState) => void
      onOpenRoute: (handler: (path: string, state?: OpenRouteState) => void) => () => void
      onOpenPreviewURL: (handler: (url: string) => void) => () => void
      onBrowserNavigation: (handler: (direction: BrowserNavigationDirection) => void) => () => void
      onCloseShortcut: (handler: () => boolean) => () => void
      onPreviewFindShortcut: (handler: () => void) => () => void
      onBrowserPasskeyFallback: (handler: (webContentsId: number, destination: string) => void) => () => void
      onBrowserNewTab: (webContentsId: number, handler: (url: string) => void) => () => void
    }
  }
}
