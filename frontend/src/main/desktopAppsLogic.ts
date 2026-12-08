import {
  closeSync, constants, fstatSync, ftruncateSync, lstatSync, openSync,
  readdirSync, readlinkSync, readSync, realpathSync, writeFileSync, type Stats,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  declaredDesktopPermissions,
  isMachineAccess,
  type DesktopAppFSEntry,
  type DesktopAppPermission,
  type InstalledDesktopApp,
} from '@shared/desktopApps'

export const VALID_APP_ID_RE = /^[a-z0-9]{26}$/
const MAX_FS_BYTES = 5 * 1024 * 1024
// Darwin's O_NOFOLLOW_ANY also rejects symlink swaps in ancestor directories.
const noSymlinks = process.platform === 'darwin' ? 0x20000000 : (constants.O_NOFOLLOW ?? 0)

// The permissions an install may grant: only what the app declares, never machine
// access for apps from outside the org, and full access only where the org allows it.
export function filterPermissionsForPolicy(
  requested: readonly DesktopAppPermission[],
  declaredCapabilities: readonly string[],
  isExternalOrg: boolean,
  allowDesktopFullAccess: boolean,
): DesktopAppPermission[] {
  return declaredDesktopPermissions(declaredCapabilities).filter((permission) =>
    requested.includes(permission) &&
    !(isExternalOrg && isMachineAccess(permission)) &&
    (permission !== 'full_access' || allowDesktopFullAccess))
}

export function syncDesktopAppBundle(
  record: InstalledDesktopApp,
  latestBundleSha256: string,
  declaredCapabilities?: string[],
): InstalledDesktopApp {
  const nextSha = latestBundleSha256.trim() || record.latestBundleSha256
  const changed = Boolean(nextSha && record.approvedBundleSha256 && nextSha !== record.approvedBundleSha256)
  return {
    ...record,
    latestBundleSha256: nextSha,
    declaredCapabilities: declaredCapabilities ?? record.declaredCapabilities,
    permissionsPaused: record.permissionsPaused || (changed && record.permissions.length > 0),
    updatedAt: new Date().toISOString(),
  }
}

export function canUseDesktopPermission(
  record: InstalledDesktopApp | undefined,
  permission: DesktopAppPermission,
): boolean {
  if (!record) return false
  if (record.permissionsPaused) return false
  if (!record.approvedBundleSha256 || record.latestBundleSha256 !== record.approvedBundleSha256) return false
  if (record.isExternalOrg && isMachineAccess(permission)) return false
  return record.permissions.includes(permission)
}

export function resolveScopedFolderTarget(
  record: InstalledDesktopApp | undefined,
  folderPath: string,
  relPath: string,
): string {
  if (!canUseDesktopPermission(record, 'fs')) {
    throw new Error('Scoped folder permission is not approved for this app bundle')
  }
  const normalizedFolder = resolve(folderPath)
  const allowed = (record!.scopedFolders ?? []).some((f) => resolve(f) === normalizedFolder)
  if (!allowed) {
    throw new Error('Folder is not in the approved scopedFolders list for this app')
  }
  if (relPath.includes('\0') || isAbsolute(relPath)) {
    throw new Error('Path must stay inside the approved folder')
  }
  const realFolder = realpathSync(normalizedFolder)
  const rel = scopedRelative(realFolder, resolve(realFolder, relPath))
  const segments = rel === '' ? [] : rel.split(sep)
  let target = realFolder
  for (const [i, segment] of segments.entries()) {
    target = join(target, segment)
    const entry = lstatSync(target, { throwIfNoEntry: false })
    if (!entry) return join(target, ...segments.slice(i + 1))
    if (entry.isSymbolicLink()) {
      target = realpathSync(target)
      scopedRelative(realFolder, target)
    }
  }
  return target
}

function scopedRelative(root: string, target: string): string {
  const rel = relative(root, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error('Path escapes approved folder')
  }
  return rel
}

function checkScopedIdentity(path: string, opened: Stats): void {
  const named = lstatSync(path)
  if (named.dev !== opened.dev || named.ino !== opened.ino || realpathSync(path) !== path) {
    throw new Error('Scoped path changed during access')
  }
}

function openScopedDescriptor(path: string, flags: number): number {
  flags |= noSymlinks | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0)
  if (process.platform !== 'linux' || !(flags & constants.O_CREAT)) return openSync(path, flags)
  const parent = dirname(path)
  const fd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | noSymlinks)
  try {
    const directory = `/proc/self/fd/${fd}`
    if (readlinkSync(directory) !== parent) throw new Error('Scoped path changed during access')
    return openSync(join(directory, basename(path)), flags)
  } finally {
    closeSync(fd)
  }
}

function withScopedDescriptor<T>(path: string, flags: number, use: (fd: number, stat: Stats) => T): T {
  const fd = openScopedDescriptor(path, flags)
  try {
    const opened = fstatSync(fd)
    if (process.platform === 'linux' && readlinkSync(`/proc/self/fd/${fd}`) !== path) {
      throw new Error('Scoped path changed during access')
    }
    checkScopedIdentity(path, opened)
    return use(fd, opened)
  } finally {
    closeSync(fd)
  }
}

export function readScopedFile(path: string): string {
  return withScopedDescriptor(path, constants.O_RDONLY, (fd, stat) => {
    if (!stat.isFile()) throw new Error('Scoped path must be a regular file')
    if (stat.size > MAX_FS_BYTES) throw new Error('File exceeds 5 MiB desktop app read limit')
    const data = Buffer.allocUnsafe(MAX_FS_BYTES + 1)
    let size = 0
    while (size < data.length) {
      const n = readSync(fd, data, size, data.length - size, null)
      if (n === 0) break
      size += n
    }
    if (size > MAX_FS_BYTES) throw new Error('File exceeds 5 MiB desktop app read limit')
    return data.toString('utf8', 0, size)
  })
}

export function writeScopedFile(path: string, content: string): boolean {
  if (Buffer.byteLength(content, 'utf8') > MAX_FS_BYTES) {
    throw new Error('File exceeds 5 MiB desktop app write limit')
  }
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) throw new Error('Scoped path must be a regular file')
  const parent = dirname(path)
  if (!existing && realpathSync(parent) !== parent) throw new Error('Scoped path changed during access')
  const flags = constants.O_WRONLY | (existing ? 0 : constants.O_CREAT | constants.O_EXCL)
  return withScopedDescriptor(path, flags, (fd, stat) => {
    if (!stat.isFile()) throw new Error('Scoped path must be a regular file')
    ftruncateSync(fd, 0)
    writeFileSync(fd, content, 'utf8')
    return true
  })
}

export function listScopedDirectory(path: string): DesktopAppFSEntry[] {
  const list = (directory: string) => readdirSync(directory, { withFileTypes: true }).map((entry) => {
    const stat = entry.isFile() ? lstatSync(join(directory, entry.name), { throwIfNoEntry: false }) : undefined
    return { name: entry.name, isDir: entry.isDirectory(), size: stat?.isFile() ? stat.size : 0 }
  })
  if (process.platform === 'win32') {
    const directory = lstatSync(path)
    if (!directory.isDirectory()) throw new Error('Scoped path must be a directory')
    checkScopedIdentity(path, directory)
    const entries = list(path)
    checkScopedIdentity(path, directory)
    return entries
  }
  return withScopedDescriptor(path, constants.O_RDONLY | constants.O_DIRECTORY, (fd, stat) => {
    if (!stat.isDirectory()) throw new Error('Scoped path must be a directory')
    const entries = list(process.platform === 'linux' ? `/proc/self/fd/${fd}` : path)
    checkScopedIdentity(path, stat)
    return entries
  })
}
