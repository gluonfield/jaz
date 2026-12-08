import { join, resolve } from 'node:path'

export function localBackendCommand(packaged: boolean, args: string[] = []) {
  if (packaged) {
    const name = process.platform === 'win32' ? 'jaz.exe' : 'jaz'
    return { command: join(process.resourcesPath, 'bin', name), args }
  }
  return { command: 'go', args: ['run', './cmd/jaz', ...args], cwd: resolve(__dirname, '../../../backend') }
}
