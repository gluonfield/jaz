import { ipcRenderer } from 'electron'
import { BROWSER_COMMAND_CHANNEL, type BrowserCommandRequest } from '@shared/browserControl'

export async function browserCommand(request: BrowserCommandRequest): Promise<unknown> {
  const result = await ipcRenderer.invoke(BROWSER_COMMAND_CHANNEL, request)
  if (result === null) throw new Error('Side browser is closed or disconnected')
  return result
}
