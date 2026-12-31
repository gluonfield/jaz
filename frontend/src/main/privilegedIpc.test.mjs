import { expect, mock, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

if (process.env.JAZ_PRIVILEGED_IPC_TEST_CHILD === '1') {
  const handlers = new Map()
  const listeners = new Map()
  const mainFrame = { url: '' }
  const sender = { id: 1, getType: () => 'window', getZoomFactor: () => 1, mainFrame, send() {} }
  const trusted = { sender, senderFrame: mainFrame }
  const subframe = { ...trusted, senderFrame: { ...mainFrame } }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 20, height: 20 }, size: { width: 20, height: 20 }, scaleFactor: 1 }
  let toggle
  let visible = false
  let glassShown = false
  let screenChecks = 0

  mock.module('electron', () => ({
    app: { isPackaged: false, getAppPath: () => import.meta.dir, getPath: () => import.meta.dir, on() {} },
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      on: (name, fn) => listeners.set(name, fn),
    },
    BaseWindow: class {
      setIgnoreMouseEvents() {}
      setAlwaysOnTop() {}
      setVisibleOnAllWorkspaces() {}
      setBounds() {}
      on() {}
      showInactive() { glassShown = true }
      hide() { glassShown = false }
    },
    BrowserWindow: class {
      static getAllWindows = () => []
      webContents = sender
      isVisible = () => visible
      isDestroyed = () => false
      getBounds = () => display.bounds
      hide() { visible = false }
      show() { visible = true }
      setAlwaysOnTop() {}
      setVisibleOnAllWorkspaces() {}
      on() {}
      loadFile() {}
      setBounds() {}
      focus() {}
    },
    screen: {
      getPrimaryDisplay: () => display,
      getDisplayMatching: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    globalShortcut: { register: (_key, fn) => { toggle = fn } },
    systemPreferences: { getMediaAccessStatus: () => {
      screenChecks += 1
      return 'granted'
    } },
    desktopCapturer: { getSources: async () => [] },
    shell: {},
  }))

  delete process.env.ELECTRON_RENDERER_URL
  const { getTrustedRendererPath } = await import('./permissions')
  mainFrame.url = pathToFileURL(getTrustedRendererPath()).href
  subframe.senderFrame.url = mainFrame.url
  const { setupLauncher } = await import('./spotlight')
  const { registerDictation } = await import('./dictation')
  const { scopedFileOperation } = await import('./desktopAppFiles')

  test.if(process.platform === 'darwin')('only the trusted launcher main frame captures pixels, places its glass or hides the launcher', async () => {
    setupLauncher(() => {})
    toggle()
    const capture = handlers.get('jaz:capture-screen-rect')
    const hide = listeners.get('jaz:hide-launcher')
    const place = listeners.get('jaz:launcher-glass')
    const rect = { x: 0, y: 0, width: 10, height: 10 }
    const anotherWindow = { ...trusted, sender: { ...sender, id: 2 } }
    const guest = { ...trusted, sender: { ...sender, getType: () => 'webview' } }
    for (const event of [subframe, guest, anotherWindow]) {
      expect(() => capture(event, rect)).toThrow()
      place(event, rect)
      expect(glassShown).toBe(false)
      hide(event)
      expect(visible).toBe(true)
    }
    place(trusted, rect)
    expect(glassShown).toBe(true)
    const url = mainFrame.url
    mainFrame.url = 'https://untrusted.example/'
    expect(() => capture(trusted, rect)).toThrow('trusted Jaz window')
    hide(trusted)
    expect(visible).toBe(true)
    expect(screenChecks).toBe(0)
    mainFrame.url = url
    await capture(trusted, rect)
    expect(screenChecks).toBe(1)
    hide(trusted)
    expect(visible).toBe(false)
  })

  test('dictation availability requires a trusted main frame', async () => {
    registerDictation()
    const availability = handlers.get('jaz:dictation:availability')
    expect(() => availability(subframe)).toThrow('trusted Jaz window')
    expect(await availability(trusted)).toEqual(expect.objectContaining({ available: false }))
  })

  test('scoped desktop file requests require an approved folder and bundle', () => {
    const record = { permissions: ['fs'], approvedBundleSha256: 'approved', latestBundleSha256: 'approved', scopedFolders: [import.meta.dir] }
    expect(() => scopedFileOperation('read', record, `${import.meta.dir}/..`, 'report.txt')).toThrow('approved scopedFolders')
    expect(() => scopedFileOperation('write', { ...record, latestBundleSha256: 'changed' }, import.meta.dir, 'report.txt', 'blocked'))
      .toThrow('not approved for this app bundle')
    expect(() => scopedFileOperation('write', record, import.meta.dir, 'report.txt')).toThrow('file content must be text')
  })
} else {
  test('privileged launcher and dictation IPC in an isolated Electron fixture', () => {
    const result = spawnSync(process.execPath, ['test', fileURLToPath(import.meta.url)], {
      env: { ...process.env, JAZ_PRIVILEGED_IPC_TEST_CHILD: '1' },
      encoding: 'utf8',
      timeout: 10_000,
    })
    expect({ status: result.status, error: result.error?.message, output: result.status ? result.stderr : '' })
      .toEqual({ status: 0, error: undefined, output: '' })
  })
}
