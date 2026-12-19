import { app, dialog, globalShortcut } from 'electron'
import console from 'node:console'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import process from 'node:process'
import { setImmediate } from 'node:timers'

if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('use-mock-keychain')
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
const [, , scenario, mode] = process.argv
app.setPath('userData', join(process.cwd(), mode + '-' + scenario))
Object.defineProperty(app, 'isPackaged', { value: mode === 'packaged' })
app.setAsDefaultProtocolClient = () => true
app.on('browser-window-created', (_event, window) => {
  window.setFocusable(false)
  window.show = () => app.exit(2)
  window.focus = () => app.exit(2)
  window.on('focus', () => app.exit(2))
})
app.once('quit', () => console.log('quit', app.isReady()))
if (scenario === 'duplicate') app.requestSingleInstanceLock = () => false
if (scenario === 'cancelled') {
  globalShortcut.register = () => false
  globalShortcut.unregister = key => console.log('released', key)
  app.whenReady().then(() => setImmediate(() => {
    app.once('before-quit', event => event.preventDefault())
    app.quit()
    setImmediate(() => {
      console.log('retry')
      app.quit()
    })
  }))
}
createRequire(import.meta.url)(join(process.cwd(), 'index.js'))
if (scenario === 'early') app.quit()
