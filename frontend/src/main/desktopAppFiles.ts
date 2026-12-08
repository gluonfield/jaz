import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { app } from 'electron'
import type { InstalledDesktopApp } from '@shared/desktopApps'
import { localBackendCommand } from './backendCommand'
import { canUseDesktopPermission } from './desktopAppsLogic'

function approvedScopedFolder(record: InstalledDesktopApp | undefined, folderPath: string): string {
  if (!record || !canUseDesktopPermission(record, 'fs')) {
    throw new Error('Scoped folder permission is not approved for this app bundle')
  }
  const folder = resolve(folderPath)
  if (!record.scopedFolders?.some((path) => resolve(path) === folder)) {
    throw new Error('Folder is not in the approved scopedFolders list for this app')
  }
  return folder
}

export function scopedFileOperation(
  operation: 'list' | 'read' | 'write',
  record: InstalledDesktopApp | undefined,
  folderPath: string,
  relPath: string,
  content?: string,
): Promise<string> {
  const folder = approvedScopedFolder(record, folderPath)
  if (operation === 'write' && typeof content !== 'string') throw new Error('Desktop file content must be text')
  const { command, args, cwd } = localBackendCommand(app.isPackaged, ['desktop-files', operation, folder, relPath])
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { cwd, maxBuffer: 32 << 20, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(content)
  })
}
