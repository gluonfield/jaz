import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BrowserWindow,
  Menu,
  type MenuItemConstructorOptions,
  type Rectangle,
  app,
  dialog,
  ipcMain,
  nativeTheme,
  session,
  shell,
} from 'electron'
import appIcon from '../assets/jaz-icon-1024.png?asset'
import { cursorDisplay } from '@main/cursorDisplay'
import { startLocalBackend, stopLocalBackend } from './backend'
import { attachBrowserNavigationCommands, attachBrowserNavigationShortcuts } from '@main/browserNavigation'
import { attachCloseShortcut } from '@main/closeShortcut'
import { attachWindowOpenHandler } from '@main/browserPopups'
import { attachWindowLifecycle, installMainDiagnostics } from './diagnostics'
import { installCredentialEncryption } from './credentialEncryption'
import { registerDictation } from './dictation'
import { configureAppPermissions, trustedWindow, trustedWindowListener } from './permissions'
import { createOidcCallbackGate, extractOidcCallbackArg } from './oidcProtocol'
import { createNotifications } from './notifications'
import { notchAccess, shareFocus } from './notchHelper'
import { attachPreviewFindShortcuts } from './previewFind'
import { installClaudeVoice } from '@main/claudeVoice'
import { installComputerControl } from '@main/computerControl'
import { installSystemPermissions } from '@main/systemPermissions'
import { installBrowserControl } from '@main/browserControl'
import { installBrowserProfileImport } from '@main/browserProfileImport'
import { attachPreviewWebviews, canOpenPreviewURL, configureBrowserSessions, openPreviewURL, previewHostPreferences, setPreviewURLTarget } from '@main/previewSession'
import { installBrowserPasswords } from '@main/browserPasswords'
import { installBrowserDownloads } from '@main/browserDownloads'
import { setupLauncher } from './spotlight'
import type { OpenRouteState } from '@shared/windowKind'
import { attachVoiceOverlay } from './voiceOverlay'
import { createUpdateController } from './updater'
import { createConnectionSession } from '@main/connectionSession'
import { readNodeCloudConfig } from '@shared/cloudConfig'
import { installDroppedFileInspection, installFileActions } from '@main/fileActions'
import { attachContextMenu } from '@main/contextMenu'
import { configureLocalBackendTransport, registerLocalBackendTransport } from '@main/localBackendTransport'
import { installDesktopApps } from '@main/desktopApps'
import { SHIM_LAUNCH_ARG, appLaunchArg, installAppImageProtocol } from '@main/desktopAppLaunchers'
import { createAssistant } from '@main/assistant'
import { extractAssistantDeepLinkArg, parseAssistantDeepLink } from '@shared/assistant'
import { LOCAL_BACKEND_URL } from '@shared/localBackend'

// Matches --color-bg under :root.dark; used as the window paint color before
// the renderer mounts so a dark launch doesn't flash white behind the content.
const DARK_BG = '#141517'

const APP_NAME = app.isPackaged ? 'Jaz' : 'Jaz Dev'

function installApplicationMenu(checkForUpdates: () => void): void {
  if (process.platform !== 'darwin') return
  const template: MenuItemConstructorOptions[] = [
    {
      label: APP_NAME,
      submenu: [
        { role: 'about', label: `About ${APP_NAME}` },
        {
          label: 'Check for Updates...',
          enabled: app.isPackaged,
          click: checkForUpdates,
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: `Hide ${APP_NAME}` },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: `Quit ${APP_NAME}` },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function openExternalURL(url: string): void {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      shell.openExternal(parsed.toString())
    }
  } catch {
    // Ignore malformed renderer input.
  }
}

// Board windows: one OS window per board, bounds remembered locally (they are
// device-specific, unlike the board's tile layout which lives in the backend).
const boardWindows = new Map<string, BrowserWindow>()
const boardBoundsFile = (): string => join(app.getPath('userData'), 'board-windows.json')

function loadBoardBounds(): Record<string, Rectangle> {
  try {
    return JSON.parse(readFileSync(boardBoundsFile(), 'utf8')) as Record<string, Rectangle>
  } catch {
    return {}
  }
}

function saveBoardBounds(boardId: string, bounds: Rectangle): void {
  try {
    writeFileSync(boardBoundsFile(), JSON.stringify({ ...loadBoardBounds(), [boardId]: bounds }))
  } catch {
    // bounds are a convenience; never fail the close over them
  }
}

function startDesktop(): void {
  app.setAppUserModelId('dev.wins.jaz')
  registerLocalBackendTransport()
  installMainDiagnostics()
  if (app.isPackaged) {
    const image = process.platform === 'linux' && process.env.APPIMAGE
    const desktopName = process.env.CHROME_DESKTOP
    try {
      if (image) app.setDesktopName(installAppImageProtocol(image))
      app.setAsDefaultProtocolClient('jaz')
    } catch (error) {
      console.warn('Could not register jaz:// links', error)
    } finally {
      if (image && desktopName) app.setDesktopName(desktopName)
    }
  }

  const rendererPath = join(__dirname, '../renderer/index.html')
  let mainWindow: BrowserWindow | null = null
  const updates = createUpdateController(() => mainWindow)
  const oidcGate = createOidcCallbackGate()
  const notifications = createNotifications(openInMain)
  const assistant = createAssistant(ensureMainWindow)
  const initialAssistantAction = extractAssistantDeepLinkArg(process.argv)
  if (initialAssistantAction) assistant.dispatch(initialAssistantAction)
  const cloudConfig = readNodeCloudConfig(process.env)
  const connectionSession = createConnectionSession({
    rendererPath,
    localEnabled: cloudConfig.localEnabled,
    startLocal: startLocalBackend,
    stopConsumers: () => notifications.stop(),
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    const assistantAction = parseAssistantDeepLink(url)
    if (assistantAction) {
      assistant.dispatch(assistantAction)
      return
    }
    oidcGate.consume(url, mainWindow)
  })

  app.once('ready', onReady)
  app.once('quit', () => {
    app.off('ready', onReady)
    oidcGate.clear()
    notifications.stop()
    assistant.teardown()
  })

  // Covers every window — main, preview webviews, and per-board windows.
  app.on('web-contents-created', (_event, contents) => {
    contents.once('destroyed', () => setPreviewURLTarget(contents, false))
    attachBrowserNavigationShortcuts(contents)
    attachPreviewFindShortcuts(contents)
    attachContextMenu(contents, { canOpenPreviewURL, openPreviewURL, backendOrigin: () => connectionSession.current().url })
    attachWindowOpenHandler(contents, shell.openExternal, (url) => openPreviewURL(url, contents))
  })

  function ensureMainWindow(showOnReady = true): BrowserWindow {
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
    const mac = process.platform === 'darwin'
    const { x, y, width, height } = cursorDisplay().workArea
    const win = new BrowserWindow({
      title: APP_NAME,
      x,
      y,
      width,
      height,
      minWidth: 940,
      minHeight: 600,
      show: false,
      icon: appIcon,
      // On macOS the window paints the native sidebar material; the renderer
      // keeps the content column opaque and lets the sidebar show through.
      backgroundColor: mac ? '#00000000' : nativeTheme.shouldUseDarkColors ? DARK_BG : '#ffffff',
      ...(mac ? { vibrancy: 'sidebar' as const, visualEffectState: 'followWindow' as const } : {}),
      titleBarStyle: mac ? 'hiddenInset' : 'default',
      trafficLightPosition: { x: 16, y: 24 },
      webPreferences: previewHostPreferences(join(__dirname, '../preload/index.js')),
    })

    mainWindow = win
    connectionSession.attach(win, true)
    assistant.attach(win)
    attachVoiceOverlay(win)
    attachWindowLifecycle(win, { label: 'main', showOnReady, onDidFinishLoad: () => updates.sendStatusTo(win) })
    attachBrowserNavigationCommands(win)
    attachCloseShortcut(win)
    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null
    })

    attachPreviewWebviews(win.webContents)

    if (process.env['ELECTRON_RENDERER_URL']) {
      win.loadURL(process.env['ELECTRON_RENDERER_URL'])
    } else {
      win.loadFile(rendererPath)
    }
    return win
  }

  // Deep link from a board window into the main app (e.g. "Open loop").
  function openInMain(path: string, state?: OpenRouteState): void {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      mainWindow.focus()
      mainWindow.webContents.send('jaz:open-route', path, state)
      return
    }
    const win = ensureMainWindow()
    win.webContents.once('did-finish-load', () => win.webContents.send('jaz:open-route', path, state))
  }

  function openBoardWindow(boardId: string): void {
    const existing = boardWindows.get(boardId)
    if (existing && !existing.isDestroyed()) {
      existing.show()
      existing.focus()
      return
    }
    const saved = loadBoardBounds()[boardId]
    const win = new BrowserWindow({
      title: 'Board — Jaz',
      width: saved?.width ?? 960,
      height: saved?.height ?? 640,
      ...(saved ? { x: saved.x, y: saved.y } : {}),
      minWidth: 420,
      minHeight: 320,
      show: false,
      icon: appIcon,
      backgroundColor: nativeTheme.shouldUseDarkColors ? DARK_BG : '#ffffff',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        additionalArguments: ['--jaz-board-window'],
      },
    })
    boardWindows.set(boardId, win)
    connectionSession.attach(win)
    attachWindowLifecycle(win, { label: `board ${boardId}` })
    attachBrowserNavigationCommands(win)
    win.on('close', () => saveBoardBounds(boardId, win.getBounds()))
    win.on('closed', () => boardWindows.delete(boardId))
    if (process.env['ELECTRON_RENDERER_URL']) {
      win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/apps/${boardId}`)
    } else {
      win.loadFile(rendererPath, { hash: `/apps/${boardId}` })
    }
  }

  function installWindowIpc(): void {
    // Renderer mirrors its theme choice here so the native chrome (macOS traffic
    // lights, native scrollbars) and any new window's paint color match.
    ipcMain.on('jaz:set-native-theme', trustedWindowListener((_event, source) => {
      if (source === 'light' || source === 'dark' || source === 'system') {
        nativeTheme.themeSource = source
      }
    }))

    ipcMain.on('jaz:set-window-buttons-visible', trustedWindowListener((event, visible) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (process.platform === 'darwin' && window && typeof visible === 'boolean') {
        window.setWindowButtonVisibility(visible)
        // Hiding resets the native button frames. Electron still remembers the configured inset.
        if (visible) window.setWindowButtonPosition(window.getWindowButtonPosition())
      }
    }))

    installCredentialEncryption()
    ipcMain.handle('jaz:start-local-backend', (event) => {
      const record = connectionSession.authorizeOwner(event)
      if (!cloudConfig.localEnabled) {
        return Promise.resolve({ ok: false, error: 'Local backend is disabled for this build' })
      }
      const document = record.document
      return startLocalBackend().then((result) => {
        connectionSession.authorizeOwner(event, document)
        return result
      })
    })
    oidcGate.registerBegin(ipcMain, connectionSession.authorizeOwner, () => mainWindow)
    ipcMain.handle('jaz:pick-directory', async (event) => {
      trustedWindow(event)
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = win
        ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory'] })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    })
    ipcMain.handle('jaz:configure-notifications', (event, config) => {
      connectionSession.authorizeOwner(event)
      const active = connectionSession.current()
      if (config?.mode !== 'off' && (active.phase !== 'connected' || config?.baseUrl !== active.url || config?.token !== active.session?.token)) {
        return false
      }
      return notifications.configure(config)
    })
    ipcMain.handle('jaz:notifications:notch-access', (event) => {
      connectionSession.authorizeOwner(event)
      return notchAccess()
    })
    ipcMain.handle('jaz:notifications:share-focus', (event) => {
      connectionSession.authorizeOwner(event)
      return shareFocus()
    })
    updates.registerIpc()

    ipcMain.on('jaz:open-board-window', trustedWindowListener((_event, boardId) => {
      if (typeof boardId === 'string' && boardId !== '') openBoardWindow(boardId)
    }))

    ipcMain.on('jaz:open-external-url', trustedWindowListener((_event, url) => {
      if (typeof url === 'string') openExternalURL(url)
    }))

    ipcMain.on('jaz:open-in-main', trustedWindowListener((_event, path, state?: OpenRouteState) => {
      if (typeof path === 'string' && path.startsWith('/')) openInMain(path, state?.startVoice === true ? { startVoice: true } : undefined)
    }))

    ipcMain.on('jaz:set-preview-url-target-active', trustedWindowListener((event, active) => {
      setPreviewURLTarget(event.sender, active === true)
    }))
  }

  function onReady(): void {
    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') app.quit()
    })
    installBrowserControl()
    installComputerControl()
    installClaudeVoice()
    if (process.platform === 'darwin') {
      installSystemPermissions()
    }
    installBrowserProfileImport()
    installBrowserPasswords()

    configureBrowserSessions(
      join(__dirname, '../preload/chrome.js'),
      join(__dirname, '../preload/passkeyFallback.js'),
      join(__dirname, '../preload/browserPasswordsFrame.js'),
    )
    installBrowserDownloads()
    installDroppedFileInspection()
    installFileActions(connectionSession)
    const desktopApps = installDesktopApps({
      preloadPath: join(__dirname, '../preload/index.js'),
      rendererPath,
      appIcon,
      attachWindow: (win, label) => {
        connectionSession.attach(win)
        attachWindowLifecycle(win, { label })
        attachBrowserNavigationCommands(win)
      },
    })
    app.once('quit', desktopApps.teardown)

    app.on('second-instance', (_event, argv) => {
      const assistantAction = extractAssistantDeepLinkArg(argv)
      if (assistantAction) {
        assistant.dispatch(assistantAction)
        return
      }
      const appId = appLaunchArg(argv)
      if (appId) {
        desktopApps.launch(appId)
        return
      }
      const callback = extractOidcCallbackArg(argv)
      if (callback) {
        oidcGate.consume(callback, mainWindow)
        return
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
      }
    })

    installApplicationMenu(updates.checkForUpdates)
    registerDictation()

    installWindowIpc()
    configureAppPermissions(session.defaultSession)
    configureLocalBackendTransport(session.defaultSession, LOCAL_BACKEND_URL)
    if (process.platform === 'darwin') {
      // Development runs inside Electron.app, so it borrows the Jaz icon. Packaged builds keep the bundle icon,
      // which follows the system icon style.
      if (!app.isPackaged) {
        app.dock?.setIcon(appIcon)
      }
      app.setAboutPanelOptions({
        applicationName: APP_NAME,
        applicationVersion: app.getVersion(),
      })
    }
    setupLauncher((window) => connectionSession.attach(window))
    app.once('quit', () => stopLocalBackend('quit'))

    // A macOS app launcher that had to start Jaz only needs it running, not on screen.
    ensureMainWindow(!process.argv.includes(SHIM_LAUNCH_ARG))
    const launchedApp = appLaunchArg(process.argv)
    if (launchedApp) desktopApps.launch(launchedApp)
    updates.start()
    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        ensureMainWindow()
        return
      }
      mainWindow.show()
      mainWindow.focus()
    })
  }
}

app.setName(APP_NAME)
if (app.requestSingleInstanceLock()) {
  startDesktop()
} else {
  app.quit()
}
