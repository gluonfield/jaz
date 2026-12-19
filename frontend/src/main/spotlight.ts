import { join } from 'node:path'
import {
  BaseWindow,
  BrowserWindow,
  app,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
  shell,
  systemPreferences,
} from 'electron'
import { trustedWindow, trustedWindowListener } from './permissions'

const LAUNCHER_HASH = '/launcher'
const LAUNCHER_SHORTCUT = 'Alt+Space'

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

let launcher: BrowserWindow | null = null
// macOS vibrancy fills a whole window, so the card's frosted glass is its own
// content-less window just under the full-screen launcher, following the card.
let glass: BaseWindow | null = null
let card: Rect | null = null
let attachSession: (window: BrowserWindow) => void

function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function buildLauncher(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().bounds
  const win = new BrowserWindow({
    width,
    height,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    // A panel becomes key and accepts typing without activating Jaz, so
    // dismissing it returns to the previous app instead of surfacing the
    // main window. Regular windows force app activation and can't do this.
    type: 'panel',
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: ['--jaz-launcher-window'],
    },
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  })
  win.on('blur', hideLauncher)
  win.on('closed', () => {
    glass?.destroy()
    if (launcher === win) launcher = null
  })
  attachSession(win)
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}${LAUNCHER_HASH}`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: LAUNCHER_HASH })
  }
  return win
}

function buildGlass(): BaseWindow {
  const win = new BaseWindow({
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    type: 'panel',
    vibrancy: 'popover',
    visualEffectState: 'active',
  })
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver', -1)
  win.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  })
  // Quitting closes the glass before the launcher, whose blur still places it.
  win.on('closed', () => {
    if (glass === win) glass = null
  })
  return win
}

function ensureLauncher(): BrowserWindow {
  if (!launcher || launcher.isDestroyed()) {
    launcher = buildLauncher()
    glass = buildGlass()
  }
  return launcher
}

function placeGlass(): void {
  if (!glass) return
  if (!card || !launcher?.isVisible()) {
    glass.hide()
    return
  }
  const origin = launcher.getBounds()
  glass.setBounds({
    x: origin.x + Math.round(card.x),
    y: origin.y + Math.round(card.y),
    width: Math.round(card.width),
    height: Math.round(card.height),
  })
  glass.showInactive()
}

function coverCursorDisplay(win: BrowserWindow): void {
  win.setBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds)
}

function presentLauncher(win: BrowserWindow): void {
  win.show()
  win.focus()
  placeGlass()
}

function concealLauncher(win: BrowserWindow): void {
  win.hide()
  placeGlass()
}

function showLauncher(): void {
  const win = ensureLauncher()
  coverCursorDisplay(win)
  presentLauncher(win)
  win.webContents.send('jaz:launcher-shown')
}

function hideLauncher(): void {
  if (!launcher || launcher.isDestroyed() || !launcher.isVisible()) return
  concealLauncher(launcher)
}

function toggleLauncher(): void {
  if (launcher && !launcher.isDestroyed() && launcher.isVisible()) hideLauncher()
  else showLauncher()
}

let screenPromptShown = false

// Screen Recording permission only applies after relaunch.
async function ensureScreenPermission(): Promise<boolean> {
  if (systemPreferences.getMediaAccessStatus('screen') === 'granted') return true
  if (!screenPromptShown) {
    screenPromptShown = true
    await desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      .catch(() => {})
    void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
  }
  return systemPreferences.getMediaAccessStatus('screen') === 'granted'
}

// In-process capture uses Jaz's own grant; a `screencapture` subprocess does not.
async function captureScreenRect(rect: Rect): Promise<{ ok: boolean; data?: string; denied?: boolean }> {
  const win = launcher
  if (!win || win.isDestroyed()) return { ok: false }
  if (Math.round(rect.width) < 2 || Math.round(rect.height) < 2) return { ok: false }

  try {
    if (!(await ensureScreenPermission())) return { ok: false, denied: true }
    const display = screen.getDisplayMatching(win.getBounds())

    concealLauncher(win)
    await delay(120)
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.size.width * display.scaleFactor),
        height: Math.round(display.size.height * display.scaleFactor),
      },
    })
    const full = (sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[0])?.thumbnail
    if (!full || full.isEmpty()) return { ok: false }
    const size = full.getSize()
    const sx = size.width / display.size.width
    const sy = size.height / display.size.height
    const x = clamp(Math.round(rect.x * sx), 0, size.width - 1)
    const y = clamp(Math.round(rect.y * sy), 0, size.height - 1)
    const shot = full.crop({
      x,
      y,
      width: clamp(Math.round(rect.width * sx), 1, size.width - x),
      height: clamp(Math.round(rect.height * sy), 1, size.height - y),
    })
    const data = shot.isEmpty() ? '' : shot.toPNG().toString('base64')
    return data ? { ok: true, data } : { ok: false }
  } catch {
    return { ok: false }
  } finally {
    if (!win.isDestroyed()) presentLauncher(win)
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

// The launcher's page shares the app's zoom, so the rects it sends are CSS
// pixels; its zoom factor scales them to screen points.
function screenRect(value: unknown, zoom: number): Rect | null {
  const { x, y, width, height } = (value ?? {}) as Rect
  if (![x, y, width, height].every((n) => typeof n === 'number')) return null
  return { x: x * zoom, y: y * zoom, width: width * zoom, height: height * zoom }
}

export function setupLauncher(attach: (window: BrowserWindow) => void): void {
  attachSession = attach
  if (process.platform !== 'darwin') return
  ipcMain.handle('jaz:capture-screen-rect', (event, value) => {
    trustedWindow(event)
    if (event.sender !== launcher?.webContents) throw new Error('Requires the Jaz launcher')
    const rect = screenRect(value, event.sender.getZoomFactor())
    return rect ? captureScreenRect(rect) : { ok: false }
  })
  ipcMain.on('jaz:hide-launcher', trustedWindowListener((event) => {
    if (event.sender === launcher?.webContents) hideLauncher()
  }))
  ipcMain.on('jaz:launcher-glass', trustedWindowListener((event, value) => {
    if (event.sender !== launcher?.webContents) return
    card = screenRect(value, event.sender.getZoomFactor())
    placeGlass()
  }))
  if (globalShortcut.register(LAUNCHER_SHORTCUT, toggleLauncher)) {
    app.once('quit', () => globalShortcut.unregister(LAUNCHER_SHORTCUT))
  }
}
