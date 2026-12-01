import { app as electronApp } from 'electron'

export const app = {
  isPackaged: false,
  getPath: (name: Parameters<typeof electronApp.getPath>[0]) => electronApp.getPath(name),
}
export { powerMonitor } from 'electron'
