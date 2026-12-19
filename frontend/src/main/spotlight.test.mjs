import { expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (process.env.JAZ_SPOTLIGHT_TEST_CHILD === '1') {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const displays = [
    { id: 1, scaleFactor: 2, bounds: { x: 0, y: 0, width: 1512, height: 982 }, size: { width: 1512, height: 982 } },
    { id: 2, scaleFactor: 1, bounds: { x: 1512, y: -200, width: 1920, height: 1080 }, size: { width: 1920, height: 1080 } },
  ]
  const inside = (display, { x, y }) => x >= display.bounds.x && x < display.bounds.x + display.bounds.width && y >= display.bounds.y && y < display.bounds.y + display.bounds.height
  let cursor = { x: 2000, y: 300 }
  const zoom = 1.25
  const app = new EventEmitter()
  const shortcuts = {}
  const handlers = {}
  const listeners = {}
  const windows = []
  const visibleDuringCapture = []

  class FakeWindow {
    constructor(options) {
      this.options = options
      this.visible = false
      this.shown = 0
      this.focused = 0
      this.events = {}
      windows.push(this)
    }
    isDestroyed() {
      return Boolean(this.destroyed)
    }
    alive() {
      if (this.destroyed) throw new TypeError('Object has been destroyed')
    }
    isVisible() {
      return this.visible
    }
    on(name, handler) {
      this.events[name] = handler
    }
    setAlwaysOnTop(_flag, level, relative = 0) {
      this.level = [level, relative]
    }
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(ignore) {
      this.ignoresMouse = ignore
    }
    setBounds(bounds) {
      this.alive()
      this.bounds = bounds
    }
    getBounds() {
      return this.bounds
    }
    show() {
      this.visible = true
      this.shown++
    }
    showInactive() {
      this.alive()
      this.visible = true
      this.shown++
    }
    focus() {
      this.focused++
    }
    hide() {
      this.alive()
      this.visible = false
    }
    destroy() {
      this.destroyed = true
      this.events.closed?.()
    }
  }
  class FakeBrowserWindow extends FakeWindow {
    constructor(options) {
      super(options)
      const frame = { url: 'http://localhost:5173/#/launcher' }
      this.sent = []
      this.webContents = { id: 1, mainFrame: frame, getType: () => 'window', getZoomFactor: () => zoom, send: (channel) => this.sent.push(channel) }
    }
    loadURL() {}
  }
  const image = (width, height) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    crop: (rect) => ({ isEmpty: () => false, toPNG: () => Buffer.from(JSON.stringify(rect)) }),
  })
  mock.module('electron', () => ({
    app,
    BaseWindow: FakeWindow,
    BrowserWindow: FakeBrowserWindow,
    desktopCapturer: {
      getSources: async () => {
        visibleDuringCapture.push(windows.map((win) => win.visible))
        return displays.map((display) => ({ display_id: String(display.id), thumbnail: image(display.size.width * display.scaleFactor, display.size.height * display.scaleFactor) }))
      },
    },
    globalShortcut: {
      register: (accelerator, handler) => {
        shortcuts[accelerator] = handler
        return true
      },
      unregister: accelerator => delete shortcuts[accelerator],
    },
    ipcMain: {
      handle: (channel, handler) => {
        handlers[channel] = handler
      },
      on: (channel, listener) => {
        listeners[channel] = listener
      },
    },
    screen: {
      getCursorScreenPoint: () => cursor,
      getPrimaryDisplay: () => displays[0],
      getDisplayNearestPoint: (point) => displays.find((display) => inside(display, point)) ?? displays[0],
      getDisplayMatching: (bounds) => displays.find((display) => inside(display, bounds)) ?? displays[0],
    },
    shell: { openExternal() {} },
    systemPreferences: { getMediaAccessStatus: () => 'granted' },
  }))
  const { setupLauncher } = await import('./spotlight')

  test('the launcher covers the cursor display with its frosted glass under the card in screen points, and both leave together', async () => {
    setupLauncher(() => {})
    shortcuts['Alt+Space']()
    const [launcher, glass] = windows
    const from = (sender) => ({ sender: sender.webContents, senderFrame: sender.webContents.mainFrame })
    const card = (rect) => listeners['jaz:launcher-glass'](from(launcher), rect)
    const state = () => ({
      launcher: { bounds: launcher.bounds, visible: launcher.visible },
      glass: { bounds: glass.bounds, visible: glass.visible, focused: glass.focused },
    })

    expect(glass.options).toMatchObject({ type: 'panel', focusable: false, transparent: true, frame: false, vibrancy: 'popover', visualEffectState: 'active' })
    expect(glass.options.roundedCorners).toBeUndefined()
    expect({ ignoresMouse: glass.ignoresMouse, below: [glass.level, launcher.level] }).toEqual({ ignoresMouse: true, below: [['screen-saver', -1], ['screen-saver', 0]] })
    expect({ launcher: launcher.bounds, focused: launcher.focused, shown: launcher.sent, glass: glass.visible }).toEqual({
      launcher: displays[1].bounds, focused: 1, shown: ['jaz:launcher-shown'], glass: false,
    })

    const reported = { x: 488.3, y: 661.7, width: 560, height: 98.5 }
    card(reported)
    const onSecond = state()

    const shot = await handlers['jaz:capture-screen-rect'](from(launcher), { x: 80, y: 40, width: 240, height: 160 })
    const afterCapture = state()

    card(null)
    const opaque = state()
    card(reported)

    listeners['jaz:hide-launcher'](from(launcher))
    const dismissed = state()

    cursor = { x: 300, y: 300 }
    shortcuts['Alt+Space']()
    const onFirst = state()
    card({ x: 324.8, y: 592.8, width: 560, height: 98.4 })
    const relaid = state()
    launcher.events.blur()
    const blurred = state()

    shortcuts['Alt+Space']()
    glass.destroy()
    launcher.events.blur()

    app.emit('quit')
    expect(shortcuts['Alt+Space']).toBeUndefined()

    expect({ onSecond, visibleDuringCapture, shot: JSON.parse(Buffer.from(shot.data, 'base64').toString()), afterCapture, opaque: opaque.glass.visible, dismissed, onFirst, relaid, blurred, quit: launcher.visible }).toEqual({
      onSecond: {
        launcher: { bounds: displays[1].bounds, visible: true },
        glass: { bounds: { x: 2122, y: 627, width: 700, height: 123 }, visible: true, focused: 0 },
      },
      visibleDuringCapture: [[false, false]],
      shot: { x: 100, y: 50, width: 300, height: 200 },
      afterCapture: onSecond,
      opaque: false,
      dismissed: {
        launcher: { bounds: displays[1].bounds, visible: false },
        glass: { bounds: { x: 2122, y: 627, width: 700, height: 123 }, visible: false, focused: 0 },
      },
      onFirst: {
        launcher: { bounds: displays[0].bounds, visible: true },
        glass: { bounds: { x: 610, y: 827, width: 700, height: 123 }, visible: true, focused: 0 },
      },
      relaid: {
        launcher: { bounds: displays[0].bounds, visible: true },
        glass: { bounds: { x: 406, y: 741, width: 700, height: 123 }, visible: true, focused: 0 },
      },
      blurred: {
        launcher: { bounds: displays[0].bounds, visible: false },
        glass: { bounds: { x: 406, y: 741, width: 700, height: 123 }, visible: false, focused: 0 },
      },
      quit: false,
    })
  })
} else {
  test('launcher windows against the Electron boundary in an isolated fixture', () => {
    const result = spawnSync(process.execPath, ['test', fileURLToPath(import.meta.url)], {
      env: { ...process.env, JAZ_SPOTLIGHT_TEST_CHILD: '1', ELECTRON_RENDERER_URL: 'http://localhost:5173' },
      encoding: 'utf8',
      timeout: 8000,
    })
    expect({ status: result.status, output: result.status ? result.stderr : '' }).toEqual({ status: 0, output: '' })
  })
}
